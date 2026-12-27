// Crash 3's own sound code, ported: the sound effect voices (sound_play 80033864, sound_control 80033C54, the release
// when an object dies 800334D0, sound_update 80034310 once a frame from frame_end) and the level music (music_update
// 80035078, music_load 80034D14, Aku Aku's tune 80034C1C). The GOOL runtime makes one when a level opens (nsf_open runs
// the ADIO and MIDI entry types' handler slot 0: sound_system_init 8003315C and music_init 80034B8C). It keeps the
// game's records and sends the SPU and sequencer work to the audio side (host.ts) as messages; with no audio side (the
// Node tests) it runs the same way, so what the scripts read back (handles, the "is it playing" queries) does not
// depend on the browser.
//
// The SPU's key status (SpuGetAllKeysStatus, which the game reads once a frame) is worked out here rather than asked
// of the audio side: a voice reports 3 (keyed on, envelope off) once its sample has played up to the block flagged as
// the end without a repeat, which is how the SPU itself stops. Each game frame counts as 1/30 s of SPU time (1470
// samples at 44100 Hz), as the engine runs game frames; the frame a sound starts in counts nothing, as frame_end
// updates the sound before it waits for the frame to pass. The page can fall behind and run a few game
// frames at once, so the audio side may still be playing the last of a sample that is over here: it gets an "end", not
// a key-off, and plays that out.
//
// Sounds can come from ADIO entries (kept in SPU memory while the level is open: entry_ref_resolve gives their SPU
// address, tagged 0xC0000002) or from SDIO entries (one per chunk of type 5), which the game streams in: it finds or
// loads the entry's page and copies it into SPU memory before the key-on (voice flags 0x38000 = 1 waiting for the
// entry, 2 for its page, 3 ready). Here every entry is in memory, so a streamed sound starts at the next
// sound_update, as when its page was already there.

import type { Nsf } from "../nsf.ts";
import type { Ram } from "../ram.ts";
import type { AudioMessage } from "./host.ts";
import { SPU_RATE, VOICES } from "./spu.ts";

const NONE = 0x6396347f;

/** The RAM globals the sound code shares with the rest of the game. */
export const SND = {
  /** The options' sound effect and music volumes (0x100 = full) and mono (≠ 0: no panning). */
  effectsOption: 0x80068f80 | 0,
  musicOption: 0x80068f84 | 0,
  mono: 0x80068f7c | 0,
  /** Every voice's pitch × this >> 12 (0x1000, or 0x1016 on some consoles: the system init at 80015770). */
  pitchScale: 0x800690b4 | 0,
  /** SsSetMVol's level (s16, 0x3FFF = full) and its step a frame (s16; game command 5 writes −0x2AA). */
  master: 0x80060afe | 0,
  masterStep: 0x80060b00 | 0,
  /** main_loop's pause signal: 1 the frame the game paused, −1 the frame it went on, else 0. */
  pauseSignal: 0x80060888 | 0,
  /** rand_range2's random seed. */
  random: 0x800609d8 | 0,
};

const UPDATE_MASK = 0x80068f1c | 0;
const CURRENT_ZONE = 0x80065d5c | 0;
/** SPU samples a game frame plays. */
const FRAME_SAMPLES = SPU_RATE / 30;

/** What the sound code needs from the GOOL runtime. */
export interface SoundWorld {
  readonly ram: Ram;
  readonly nsf: Nsf;
  /** FUN_8001EC2C(p, out, 1): a world point (x.8) in the listener's camera space (x.8: x right, y up, z ahead). */
  viewPoint(p: number[]): number[];
  /** entry_ref_resolve on the word at `wordAddress`: the entry, −10 for the null EID, 0 when not in the level. */
  resolve(wordAddress: number): number;
  cos(a: number): number;
  atan2(y: number, x: number): number;
}

/**
 * A sound effect voice, 0x50 bytes at 8006C7D8 + 0x50 n (n = the SPU voice), or the template the next sound starts
 * from (8006CF74). Offsets from the flags word (+4).
 */
interface Voice {
  /** sound_play's return value (slot +0, counter 80060AE8). */
  handle: number;
  /**
   * +0: 1 stop now, 2 stop when the fades end, 4 the next volume / pitch / place is a fade target, 8 playing, 0x10
   * waiting out its delay, 0x40 volume fade, 0x80 pitch fade, bits 9-12 its reach (RANGE: 0 heard the same everywhere,
   * else each step up carries twice as far), 0x2000 reverb, 0x4000 (debug text), 0x38000 the streamed sample's state,
   * 0x40000 waiting for it, bits 19-24 the SPU voice.
   */
  flags: number;
  /** +8 the object (1 in the template: whoever plays it), +0xC the sample (an EID or entry word), +0x10 the sample to play next (sound_control 13). */
  obj: number;
  sample: number;
  next: number;
  /** +0x18 times to play, +0x19 priority, +0x1A volume (s16), +0x1C delay in frames, +0x1E pitch (0x1000 = 44100 Hz). */
  repeat: number;
  priority: number;
  volume: number;
  delay: number;
  pitch: number;
  /** +0x20 the place in camera space, +0x2C in the world. */
  view: number[];
  world: number[];
  /** +0x38 / +0x3A fade targets, +0x3C / +0x40 volume fade frames and step, +0x44 / +0x48 the pitch fade's. */
  volumeTarget: number;
  pitchTarget: number;
  volumeFrames: number;
  volumeStep: number;
  pitchFrames: number;
  pitchStep: number;
}

const blank = (): Voice => ({
  handle: 0, flags: 0, obj: 0, sample: 0, next: NONE, repeat: 0, priority: 0, volume: 0, delay: 0, pitch: 0,
  view: [0, 0, 0], world: [0, 0, 0], volumeTarget: 0, pitchTarget: 0, volumeFrames: 0, volumeStep: 0, pitchFrames: 0,
  pitchStep: 0,
});

/** What the SPU has on a hardware voice: its sample, volumes and pitch register, and how far it has played. */
interface SpuVoice {
  eid: number;
  left: number;
  right: number;
  pitch: number;
  on: boolean;
  /** Samples played since the key-on, and how many the sample has up to its end (Infinity: it repeats). */
  played: number;
  /** Keyed on by a script since the last sound_update: no time has passed for it yet. */
  fresh: boolean;
  length: number;
}

/** A music sequence's slot (8006CFC8 + 0x14 i): its volume now, and a crescendo / decrescendo in libsnd ticks. */
interface SeqSlot {
  volume: number;
  target: number;
  ticks: number;
}

const s16 = (v: number) => (v << 16) >> 16;
const u16 = (v: number) => v & 0xffff;

/** music_init (80034B8C): the first sound effect voice; the music plays on the 16 below it, in every level. */
const FIRST_EFFECT = 0x10;

/** The bits of a voice's flags that hold its reach, and where they start. */
const RANGE = 0x1e00, RANGE_AT = 9;

/** FUN_80033000: how far a level's sounds carry unless the script says otherwise. */
function levelRange(level: number): number {
  return [5, 0xa, 0xd, 0xe, 0x11, 0x13, 0x14, 0x15, 0x17, 0x19, 0x1c, 0x1f, 0x20, 0x21, 0x25, 0x27].includes(level) ? 6 : 5;
}

/**
 * Samples a sound plays before the SPU stops it: up to the end of the first block flagged as the end (flags bit 0),
 * or Infinity when that block also has the repeat flag (bit 1).
 */
function sampleLength(data: Uint8Array): number {
  for (let at = 0; at + 16 <= data.length; at += 16) {
    const flags = data[at + 1];
    if (flags & 1) return flags & 2 ? Infinity : (at / 16 + 1) * 28;
  }
  return Infinity; // no end flag: the SPU would play on through memory
}

export class GameSound {
  private readonly world: SoundWorld;
  private readonly ram: Ram;
  private readonly post: (m: AudioMessage) => void;
  /** FUN_80033000's reach for this level. */
  private readonly range: number;
  private readonly first = FIRST_EFFECT;
  private voices: Voice[] = Array.from({ length: VOICES }, blank);
  private readonly template = blank();
  private readonly spu: SpuVoice[] = Array.from({ length: VOICES }, () => ({
    eid: 0, left: 0, right: 0, pitch: 0, on: false, played: 0, fresh: false, length: 0,
  }));
  /** Sample lengths by EID, and which samples are streamed (SDIO). */
  private readonly lengths = new Map<number, number>();
  private readonly streamed = new Set<number>();
  /** 80060AE8: the last handle given. */
  private handles = 0;
  /** 80060A00: frames a fade takes (sound_control 6). */
  private fadeFrames = 0;
  /** 80060AF0 / 80060AF2: the sound effects' and the music's volume (0x3FFF = full); 80060A18 / 80060A14 the options. */
  private effectsVolume = 0;
  private musicVolume = 0;
  private effectsOption = 0;
  private musicOption = 0;

  // ---- music ----
  /** 80060B18: 0 none, 1 to load, 2 loading, 3 playing, 4 fading out before the next. */
  private musicState = 0;
  /** 80060AF8: the MIDI entry playing; 80060AFC its sequence count. */
  private musicEid = NONE;
  private seqCount = 0;
  /** 80060B1C: the instruments (VAB) are open: the first music's, kept for the level. */
  private vab: { vh: Uint8Array; body: Uint8Array } | null = null;
  /** 80060B1E: a sequence set (SEP) is open. */
  private sepOpen = false;
  /** 80060A1C: frames waited before a load; 80060A0C: frames left of the fade-out; 80060A10: the music asked for. */
  private loadWait = 0;
  private fadeWait = 0;
  private pending = 0;
  /** 80060B08: Aku Aku's tune plays (0x3FFF) or not (0). */
  private aku = 0;
  /** 8006E860: libsnd mixes the music in mono. */
  private musicMono = false;
  private seqs: SeqSlot[] = [];

  /** Sound effects started, and the music entries loaded (for the tests). */
  started = 0;
  readonly musicLoaded: number[] = [];

  constructor(world: SoundWorld, level: number, post: ((m: AudioMessage) => void) | null) {
    this.world = world;
    this.ram = world.ram;
    this.post = post ?? (() => {});
    this.range = levelRange(level);
    const ram = this.ram;
    for (const e of world.nsf.entries.values()) {
      if ((e.type !== 12 && e.type !== 20) || !e.items[0]) continue;
      const eid = e.eid >>> 0;
      this.lengths.set(eid, sampleLength(e.items[0]));
      if (e.type === 20) this.streamed.add(eid);
    }
    this.post({ t: "reset" });
    // Crash 3 never turns the SPU's reverb on (SpuSetReverb 80050554 is only called with 0), though the voices keep
    // flag 0x2000
    this.post({ t: "reverb", preset: null, depth: 0 });
    for (const e of world.nsf.entries.values()) {
      if ((e.type === 12 || e.type === 20) && e.items[0]) this.post({ t: "sample", eid: e.eid >>> 0, data: e.items[0] });
    }
    // sound_system_init (8003315C): no voice playing, the template reset, the effects' volume from the option, the
    // master volume full
    this.resetTemplate();
    this.effectsOption = ram.r32(SND.effectsOption);
    this.effectsVolume = s16((Math.imul(this.effectsOption, 0x3fff00)) >> 16);
    ram.w16(SND.master, 0x3fff);
    ram.w16(SND.masterStep, 0);
    this.post({ t: "master", volume: 0x7f });
    this.aku = 0;
    // music_init (80034B8C): the music's volume from the option, no music, the VAB and SEP closed
    this.musicOption = ram.r32(SND.musicOption);
    this.setMusicVolume(s16(Math.imul(this.musicOption, 0x3fff00) >> 16));
    this.musicEid = NONE;
    this.musicState = 0;
  }

  /** nsf_close's ADIO and MIDI handlers (80033238, 800351EC): everything stops. */
  close(): void {
    this.post({ t: "reset" });
  }

  // ---- sound effects ------------------------------------------------------------------------------------------------

  /** FUN_80033050: the template the next sound starts from. */
  private resetTemplate(): void {
    const t = this.template;
    t.next = NONE;
    t.repeat = 1;
    t.priority = 0x80;
    t.volume = 0x3fff;
    t.pitch = 0x1000;
    t.obj = 1;
    t.delay = 0;
    t.view = [0, 0, 0];
    t.flags = (t.flags & 0xfff82000 & ~RANGE) | (this.range << RANGE_AT) | 0x2000;
  }

  /** Sounds only run while the game updates (g_updateMask 0x1000), or for objects that run through a pause. */
  private running(obj: number): boolean {
    return (this.ram.r32(UPDATE_MASK) & 0x1000) !== 0 || (this.ram.r32(obj + 0x100) & 0x40000) !== 0;
  }

  /** Draw kinds 6 and 7 (obj+0x120) are screen space: their sounds are not placed. Object 0 is taken as placed. */
  private onScreen(obj: number): boolean {
    return obj !== 0 && ((this.ram.u8at(obj + 0x120) - 6) >>> 0) < 2;
  }

  private position(obj: number): number[] {
    return [0, 1, 2].map((i) => this.ram.r32(obj + 0x60 + 4 * i));
  }

  /** The EID a sample word names (an EID, or an entry record whose +4 is the EID). */
  private eidOf(word: number): number {
    if (word & 1) return word >>> 0;
    return word ? this.ram.r32(word + 4) >>> 0 : 0;
  }

  /**
   * sound_play (80033864, GOOL opcode 0x41): the sample the word at `refAddr` names, at `volume` (0x3FFF = full), for
   * `obj` or the object sound_control 5 gave. The handle; -99 when sound is off, the game does not update, or there is
   * no voice or no sample.
   */
  play(obj: number, refAddr: number, volume: number): number {
    const v = this.ram.r32(SND.effectsOption) === 0 || !this.running(obj) ? -1 : this.pickVoice();
    const t = this.template;
    const address = v < 1 ? -14 : this.lookUp(t, refAddr);
    if (address === -14) {
      this.resetTemplate();
      return -99;
    }
    if (t.flags & 0x38000) t.flags |= 0x40000;
    const s: Voice = { ...t, handle: this.voices[v].handle, view: [...t.view], world: [...t.world] };
    this.voices[v] = s;
    s.volume = s16((volume * this.effectsVolume) >> 14);
    if (s.flags & 0x40 && s.volumeFrames) s.volumeStep = Math.trunc((s16(s.volumeTarget) - s.volume) / s.volumeFrames);
    if (s.obj === 1) s.obj = obj;
    if (s.obj) {
      s.world = this.position(s.obj);
      s.view = this.world.viewPoint(s.world);
    }
    this.resetTemplate();
    s.flags = (s.flags & 0xfe07ffff) | ((v & 0x3f) << 19);
    const hw = this.spu[v];
    if (this.onScreen(s.obj) || !(s.flags & RANGE)) {
      hw.left = hw.right = Math.max(0, Math.min(0x3fff, s.volume));
      s.flags &= ~RANGE;
    } else [hw.left, hw.right] = this.pan(s);
    hw.pitch = this.pitchRegister(s.pitch);
    hw.eid = address > 0 ? address : 0;
    if (!(s.flags & 0x40010)) {
      this.keyOn(v);
      hw.fresh = true;
    }
    s.handle = ++this.handles;
    s.flags |= 8;
    this.started++;
    return s.handle;
  }

  /**
   * FUN_80033760: points `s` at the sample the word at `refAddr` names. A sample in SPU memory (ADIO): its address
   * (here its EID); a streamed one (SDIO) or one not in the level: 0, the voice waiting (flags 0x48000); the null EID:
   * −14.
   */
  private lookUp(s: Voice, refAddr: number): number {
    const word = this.ram.r32(refAddr);
    s.flags &= ~0x38000;
    s.sample = word;
    const r = this.world.resolve(refAddr);
    if (r !== 0) {
      if (r > -0xff) return -14;
      const eid = this.eidOf(this.ram.r32(refAddr));
      if (!this.streamed.has(eid)) return eid;
    }
    s.flags = (s.flags & 0xfffc7fff) | 0x48000;
    return 0;
  }

  /** The same for a voice's next sample (sound_update), from the word itself. */
  private lookUpNext(s: Voice): number {
    const word = s.next;
    s.flags &= ~0x38000;
    s.sample = word;
    if ((word >>> 0) === NONE) return -14;
    const eid = this.eidOf(word);
    if (this.lengths.has(eid) && !this.streamed.has(eid)) return eid;
    s.flags = (s.flags & 0xfffc7fff) | 0x48000;
    return 0;
  }

  /** The SPU pitch register for a voice's pitch (× 800690B4 >> 12). */
  private pitchRegister(pitch: number): number {
    return u16((u16(pitch) * this.ram.r32(SND.pitchScale)) >> 12);
  }

  /** rand_range2(n): the game's random number below n. */
  randomBelow(n: number): number {
    const ram = this.ram;
    const seed = (Math.imul(ram.r32(SND.random), 0x41c64e6d) + 0x3039) >>> 0;
    ram.w32(SND.random, seed);
    return (Math.floor(seed / 0xf) % 0x7ffffff) % n;
  }

  /**
   * FUN_8003359C: a voice from the first effect voice up that is not playing; else the quietest of those with the
   * lowest priority, when that is no higher than the new sound's (at the same priority, a voice louder than 0x7FF is
   * taken only half the time); else −1.
   */
  private pickVoice(): number {
    let low = 0xff;
    for (let v = this.first; v < VOICES; v++) {
      low = Math.min(low, this.voices[v].priority);
      if (!(this.voices[v].flags & 8)) return v;
    }
    if (low > this.template.priority) return -1;
    let best = -1, quietest = 0x3fff;
    for (let v = this.first; v < VOICES; v++) {
      if (this.voices[v].priority !== low) continue;
      const loud = Math.max(Math.abs(s16(this.spu[v].left)), Math.abs(s16(this.spu[v].right)));
      if (loud < quietest) [best, quietest] = [v, loud];
    }
    if (low === this.template.priority && quietest > 0x7ff && this.randomBelow(100) > 0x31) return -1;
    return best;
  }

  private keyOn(v: number): void {
    const hw = this.spu[v];
    const s = this.voices[v];
    if (this.over(v)) this.post({ t: "end", voice: v });
    hw.on = true;
    hw.played = 0;
    hw.fresh = false;
    hw.length = this.lengths.get(hw.eid) ?? 0;
    this.post({
      t: "keyOn", voice: v, eid: hw.eid, pitch: hw.pitch, left: hw.left, right: hw.right, reverb: (s.flags & 0x2000) !== 0,
      tag: 0,
    });
  }

  private keyOff(v: number): void {
    this.post({ t: this.over(v) ? "end" : "keyOff", voice: v });
    this.spu[v].on = false;
  }

  /** The voice's sample has played to its end, as the game counts it. */
  private over(v: number): boolean {
    const hw = this.spu[v];
    return hw.on && hw.played >= hw.length;
  }

  private sendVolume(v: number): void {
    const hw = this.spu[v];
    this.post({ t: "set", voice: v, left: hw.left, right: hw.right });
  }

  private sendPitch(v: number): void {
    this.post({ t: "set", voice: v, pitch: this.spu[v].pitch });
  }

  /**
   * FUN_8003328C: the volumes for a voice at its camera-space point. d is half the squared distance (FUN_8003AE90) to a
   * point 0x4B000 ahead of the camera, in units of 1 << (its reach + 6). Full within 0x8000; beyond, volume x 0x8000 / d,
   * louder on the side it is on (unless the options set mono, 80068F7C).
   */
  private pan(s: Voice): [number, number] {
    const volume = s.volume, unit = ((s.flags & RANGE) >> RANGE_AT) + 6;
    const x = s.view[0] >> unit, z = (s.view[2] - 0x4b000) >> unit;
    const d = Math.floor((x * x + z * z) / 2) | 0;
    let left = volume, right = volume;
    if (d >= 0x8000) {
      const c = this.world.cos(this.world.atan2(z, x));
      const v = Math.trunc((volume * 0x8000) / d);
      let l = v, r = v;
      if (this.ram.r32(SND.mono) === 0) {
        l = (v + v * (0x1000 - c)) >> 11;
        r = (v + v * (c + 0x1000)) >> 11;
      }
      left = l < volume ? Math.max(0, l) : volume;
      right = r < volume ? Math.max(0, r) : volume;
    }
    return [Math.min(0x3fff, left), Math.min(0x3fff, right)];
  }

  /**
   * sound_control (80033C54, GOOL opcode 0x42). `target`: 0 the template (the next sound), −1 every sound of `obj`,
   * else a handle. `op` bits 0-27: 0 volume, 1 pitch, 2 world place, 3 camera-space place, 4 times to play, 5
   * object, 6 fade frames, 7 start delay, 8 its reach (0 the same everywhere and not following its object, 1 the
   * level's own), 10 debug text, 11 reverb, 12 priority, 13 the sample to play next (with no operand: whether there is
   * one), 14 with 0x100: whether it has started, else how open the mouth is (speech); bit 31 stop, bit 30 stop when the
   * fades end, bit 29 fade to the value. `at` is the operand's address (a place is 3 words
   * there); `given` stands in for its value.
   */
  control(target: number, op: number, at: number, obj: number, given?: number): number {
    const ram = this.ram;
    if (!this.running(obj) || target <= -99) return 0;
    const value = given ?? (at ? ram.r32(at) : 0);
    const kind = op & 0xfffffff;
    for (let v = this.first; v < VOICES; v++) {
      const voice = this.voices[v];
      const t = target >>> 0;
      if (t !== 0 && ((t + 2) >>> 0) > 1 && voice.handle !== target) continue;
      if (target === -1 && voice.obj !== obj) continue;
      if (target !== 0 && !(voice.flags & 8)) continue;
      const s = target === 0 ? this.template : voice;
      const live = target !== 0;
      if (op & 0x80000000) s.flags |= 1;
      if (op & 0x40000000) s.flags |= 2;
      if (op & 0x20000000) s.flags |= 4;
      let volume = false, pitch = false;
      switch (kind) {
        case 0:
          if (s.flags & 4) {
            s.volumeTarget = s16(Math.imul(value, this.effectsVolume) >> 14);
            s.volumeFrames = this.fadeFrames;
            if (live && this.fadeFrames) s.volumeStep = Math.trunc((s16(s.volumeTarget) - s.volume) / this.fadeFrames);
            s.flags |= 0x40;
          } else {
            s.volume = s16(Math.imul(value, this.effectsVolume) >> 14);
            volume = live;
          }
          break;
        case 1:
          if (!(s.flags & 4)) {
            s.pitch = u16(value);
            pitch = live;
          } else {
            s.pitchTarget = u16(value);
            s.pitchStep = this.fadeFrames ? Math.trunc((s.pitchTarget - u16(s.pitch)) / this.fadeFrames) : 0;
            s.pitchFrames = this.fadeFrames;
            s.flags |= 0x80;
          }
          break;
        case 2:
        case 3: {
          let p = [0, 1, 2].map((i) => ram.r32(at + 4 * i));
          if (kind === 2) {
            // the camera-space point goes back over the operand
            p = this.world.viewPoint(p);
            p.forEach((x, i) => ram.w32(at + 4 * i, x));
          }
          if (!(s.flags & 4)) {
            s.view = p;
            volume = live;
          }
          break;
        }
        case 4: s.repeat = value & 0xff; break;
        case 5: s.obj = value; break;
        case 6: this.fadeFrames = value || 1; break;
        case 7:
          s.delay = s16(value);
          s.flags |= 0x10;
          break;
        case 8: s.flags = (s.flags & ~RANGE) | ((value === 1 ? this.range : value & 0xf) << RANGE_AT); break;
        case 10: s.flags = (s.flags & ~0x4000) | ((value & 0x100) << 6); break;
        case 11: s.flags = (s.flags & ~0x2000) | ((value & 0x100) << 5); break;
        case 12: s.priority = value & 0xff; break;
        case 13:
          if (!at && given === undefined) return (s.next >>> 0) !== NONE ? 1 : 0;
          s.next = value;
          break;
        case 14:
          return value === 0x100 ? ((s.flags & 0x40010) === 0 ? 1 : 0) : this.mouth(s);
      }
      if (volume) {
        [this.spu[v].left, this.spu[v].right] = this.pan(s);
        this.sendVolume(v);
      }
      if (pitch) {
        this.spu[v].pitch = this.pitchRegister(s.pitch);
        this.sendPitch(v);
      }
      if (target >= 0) return 0;
    }
    return target >= 0 ? -1 : 0;
  }

  /**
   * sound_control 14 (800340A8): speech entries have a second item, the number of its 4-bit steps and the steps: how open
   * the mouth is on each frame of the object's state (frames since it began, +0xDC less +0xE0, and 2 ahead).
   */
  private mouth(s: Voice): number {
    const steps = this.world.nsf.entries.get(this.eidOf(s.sample) | 0)?.items[1];
    if (!steps || !s.obj) return 0;
    const n = (this.ram.r32(s.obj + 0xdc) - this.ram.r32(s.obj + 0xe0) + 2) | 0;
    if (n < 0 || n >= new DataView(steps.buffer, steps.byteOffset).getInt32(0, true)) return 0;
    const pair = steps[4 + (n >> 1)];
    return n & 1 ? pair >> 4 : pair & 0xf;
  }

  /**
   * FUN_800334D0 (from 8001A844, an object removed): its sounds fade over 60 frames, as sound_control(handle,
   * stop when the fades end, volume 0) does, and lose their object and priority.
   */
  release(obj: number): void {
    if (!obj) return;
    for (let v = this.first; v < VOICES; v++) {
      const s = this.voices[v];
      if (!(s.flags & 8) || s.obj !== obj) continue;
      this.fadeFrames = 0x3c;
      this.control(s.handle, 0x40000000, 0, s.obj, 0);
      s.obj = 0;
      s.priority = 0;
    }
  }

  /** FUN_800342B8: the voice stops. */
  private stop(v: number): void {
    this.keyOff(v);
    this.voices[v].flags &= ~8;
  }

  // ---- once a frame -------------------------------------------------------------------------------------------------

  /** The SPU's key status as SpuGetAllKeysStatus reads it after a frame: 3 for a voice whose sample has ended. */
  private keyStatus(): number[] {
    return this.spu.map((hw) => {
      if (!hw.on) return 0;
      if (hw.fresh) {
        hw.fresh = false;
        return 1;
      }
      hw.played += (FRAME_SAMPLES * Math.min(hw.pitch, 0x4000)) / 0x1000;
      return hw.played >= hw.length ? 3 : 1;
    });
  }

  /**
   * sound_update (80034310), from frame_end: the options' volumes, the music, the master fade and the pause's, then
   * every sound effect voice: streamed samples, delays, repeats and the next sample, fades, following the object, and
   * the stops.
   */
  update(): void {
    const ram = this.ram;
    if (ram.r32(SND.effectsOption) !== this.effectsOption) {
      this.effectsOption = ram.r32(SND.effectsOption);
      this.effectsVolume = s16(Math.imul(this.effectsOption, 0x3fff00) >> 16);
    }
    if (ram.r32(SND.musicOption) !== this.musicOption) {
      this.musicOption = ram.r32(SND.musicOption);
      this.setMusicVolume(s16(Math.imul(this.musicOption, 0x3fff00) >> 16));
    }
    const zone = ram.r32(CURRENT_ZONE);
    if (zone) this.musicUpdate(ram.r32(zone + 0x10) + 0x2e4);
    const step = ram.s16(SND.masterStep);
    if (step) {
      let master = ram.s16(SND.master), next = step;
      if (step < 0 && master < -step) [master, next] = [0, 0];
      if (next > 0 && 0x3fff - master < next) [master, next] = [0x3fff, 0];
      ram.w16(SND.masterStep, next);
      master = s16(master + next);
      ram.w16(SND.master, master);
      this.post({ t: "master", volume: master >> 7 });
    }
    // the pause: the master fades out (and Aku Aku's tune pauses), and back in when the game goes on
    const signal = ram.r32(SND.pauseSignal);
    if (signal === 1) {
      ram.w16(SND.masterStep, -0x222);
      if (this.aku && this.seqCount > 1 && this.musicState === 3) this.post({ t: "seq", op: "pause", seq: 1 });
    }
    if (signal === -1) {
      ram.w16(SND.masterStep, 0x667);
      if (this.aku && this.seqCount > 1 && this.musicState === 3) this.post({ t: "seq", op: "replay", seq: 1 });
    }
    this.seqFades();

    const status = this.keyStatus();
    let busy = false; // as in the game, once a fade runs this frame the later "stop when the fades end" voices wait
    for (let v = this.first; v < VOICES; v++) {
      const s = this.voices[v];
      if (!(s.flags & 8)) continue;
      let stage = this.streamState(v, s);
      for (;;) {
        if (stage === "fades") {
          busy = this.fades(v, s, busy);
          if (s.flags & 1 || (!busy && s.flags & 2)) this.stop(v);
          break;
        }
        if (s.flags & 0x40000) break;
        if (s.flags & 0x10) {
          const d = s.delay;
          s.delay = s16(d - 1);
          if (s16(d) !== 1) break;
          s.flags &= ~0x10;
          this.keyOn(v);
          status[v] = 1;
        }
        if (status[v] !== 3) {
          stage = "fades";
          continue;
        }
        if ((s.repeat & 0xff) > 1) {
          s.repeat = (s.repeat - 1) & 0xff;
          this.keyOn(v);
          status[v] = 1;
          stage = "fades";
          continue;
        }
        if ((s.next >>> 0) === NONE) {
          this.stop(v);
          if (s.flags & 1 || (!busy && s.flags & 2)) this.stop(v);
          break;
        }
        const address = this.lookUpNext(s);
        s.next = NONE;
        if (address === 0) {
          stage = this.streamState(v, s);
          continue;
        }
        this.spu[v].eid = address > 0 ? address : 0;
        this.keyOn(v);
        status[v] = 1;
      }
    }
  }

  /**
   * The streamed sample's states (flags 0x38000): 1 waits for the entry (entry_ref_resident), 2 for its page in SPU memory,
   * 3 has it; then the key-on comes after at least a frame's delay. Every entry here is in memory, so states 1 and 2
   * go on at once (the page already there).
   */
  private streamState(v: number, s: Voice): "loop" | "fades" {
    const state = (s.flags >> 15) & 7;
    if (state < 1 || state > 3) return "loop";
    const eid = this.eidOf(s.sample);
    if (state === 1 && !this.lengths.has(eid)) return "loop"; // not in the level: it waits for good
    this.spu[v].eid = eid;
    s.flags &= 0xfff87fff;
    if (!(s.flags & 0x10) || s.delay === 0) {
      s.flags |= 0x10;
      s.delay = 1;
    }
    return "loop";
  }

  /** sound_update's fades and following for voice v (from 80034878); returns whether a fade still runs. */
  private fades(v: number, s: Voice, busy: boolean): boolean {
    const hw = this.spu[v];
    let volume = false;
    if (s.flags & 0x40) {
      s.volume = s16(s.volume + s.volumeStep);
      if (--s.volumeFrames < 1) s.flags &= ~0x40;
      else busy = true;
      volume = true;
      if (this.onScreen(s.obj)) hw.left = hw.right = Math.max(0, Math.min(0x3fff, s.volume));
      else [hw.left, hw.right] = this.pan(s);
    }
    if (s.flags & 0x80) {
      s.pitch = u16(s.pitch + s.pitchStep);
      if (--s.pitchFrames < 1) s.flags &= ~0x80;
      else busy = true;
      hw.pitch = this.pitchRegister(s.pitch);
      this.sendPitch(v);
    }
    if (s.flags & RANGE && s.obj) {
      s.world = this.position(s.obj);
      s.view = this.world.viewPoint(s.world);
      [hw.left, hw.right] = this.pan(s);
      volume = true;
    }
    if (volume) this.sendVolume(v);
    return busy;
  }

  // ---- music --------------------------------------------------------------------------------------------------------

  /** FUN_8003505C (from the camera's zone change, FUN_80021E60, unless its flags have 4): the music may start. */
  musicStart(): void {
    if (this.musicState === 0) this.musicState = 1;
  }

  /**
   * music_update (80035078) with the word naming the current zone's music (zone header +0x2E4): when it names other
   * music than the one playing, the first sequence fades out over 30 ticks (unless Aku Aku's tune plays), then the
   * new music loads.
   */
  private musicUpdate(refAddr: number): void {
    if (this.musicState === 0) return;
    if (this.musicState === 4 && (this.fadeWait === 0 || --this.fadeWait === 0)) this.musicState = 1;
    let load = this.musicState < 3;
    if (this.musicState === 3) {
      const word = this.ram.r32(refAddr);
      const eid = this.eidOf(word);
      if (eid !== this.musicEid) {
        if (this.aku === 0 && this.vab && this.pending === 0) {
          this.fade(0, -(this.musicVolume >> 7), 0x1e);
          this.fadeWait = 0x1e;
          this.pending = refAddr;
          this.musicState = 4;
          return;
        }
      }
      load = false;
      const mono = this.ram.r32(SND.mono) !== 0; // SsSetMono 8005AA14 / SsSetStereo 8005AA28
      if (mono !== this.musicMono) this.post({ t: "mono", on: (this.musicMono = mono) });
    }
    if (load && this.musicState > 0) this.musicLoad(refAddr);
  }

  /**
   * music_load (80034D14): after waiting 3 frames, closes the music playing and opens the one the word names (its
   * MIDI entry: item 0 [u32 sequence count, the entry holding the VAB header as its item 1, 7 INST entries holding
   * the VAB body's parts], item 2 the SEP); the first music of the level opens the instruments, kept for the level.
   * Its sequences start at the music's volume (the first music) or fade in over 30 ticks; sequence 0 plays.
   */
  private musicLoad(refAddr: number): void {
    if (this.aku !== 0) return;
    const first = this.vab === null;
    if (this.musicState === 1) {
      if (this.loadWait < 3) {
        this.loadWait++;
        return;
      }
      this.loadWait = 0;
      if (this.musicEid !== NONE && this.sepOpen) {
        this.post({ t: "unmusic" });
        this.sepOpen = false;
      }
      if ((this.ram.r32(refAddr) >>> 0) === NONE) {
        this.musicEid = NONE;
        return;
      }
      this.world.resolve(refAddr);
      this.musicEid = this.eidOf(this.ram.r32(refAddr));
    }
    if ((this.ram.r32(refAddr) >>> 0) === NONE) {
      this.musicState = 0;
      this.musicEid = NONE;
      return;
    }
    this.musicState = 2;
    this.pending = 0;
    const nsf = this.world.nsf;
    const entry = nsf.entries.get(this.eidOf(this.ram.r32(refAddr)) | 0);
    if (!entry || entry.items.length < 3) return; // the entries are never all there: it waits
    this.musicState = 3;
    const head = new DataView(entry.items[0].buffer, entry.items[0].byteOffset, entry.items[0].byteLength);
    this.seqCount = head.getInt16(0, true);
    if (!this.vab) {
      const vh = nsf.entries.get(head.getInt32(4, true))?.items[1];
      const parts: { index: number; data: Uint8Array }[] = [];
      for (let i = 0; i < 7; i++) {
        const inst = nsf.entries.get(head.getInt32(8 + 4 * i, true));
        if (!inst?.items[1]) continue;
        const index = new DataView(inst.items[0].buffer, inst.items[0].byteOffset).getUint32(0, true);
        parts.push({ index, data: inst.items[1] });
      }
      parts.sort((a, b) => a.index - b.index);
      const body = new Uint8Array(parts.reduce((n, p) => n + p.data.length, 0));
      let o = 0;
      for (const p of parts) {
        body.set(p.data, o);
        o += p.data.length;
      }
      if (!vh) return;
      this.vab = { vh, body };
    }
    this.post({ t: "music", vh: this.vab.vh, body: this.vab.body, sep: entry.items[2], voices: this.first });
    this.sepOpen = true;
    this.musicLoaded.push(entry.eid >>> 0);
    const full = this.musicVolume >> 7;
    this.seqs = [];
    for (let seq = 0; seq < this.seqCount; seq++) {
      // FUN_80035224: the second sequence (Aku Aku's tune) starts at Aku Aku's volume
      const start = first ? full : 0;
      const volume = this.seqCount >= 2 && seq === 1 ? Math.min(0x7f, this.aku) : start;
      this.seqs[seq] = { volume, target: volume, ticks: 0 };
      this.post({ t: "seqVolume", seq, left: volume, right: volume });
      if (!first) this.fade(seq, full, 0x1e);
    }
    this.post({ t: "seq", op: "play", seq: 0, loops: 0 });
  }

  /** SsSeqSetCrescendo / SsSeqSetDecrescendo: a sequence's volume changes by `by` over `ticks` (60 a second). */
  private fade(seq: number, by: number, ticks: number): void {
    const f = this.seqs[seq];
    if (!f) return;
    f.target = Math.max(0, Math.min(0x7f, f.volume + by));
    f.ticks = ticks;
  }

  /** The sequence fades: libsnd's tick runs at 60 a second (SsSetTickMode(SS_TICK60) in music_init), 2 a frame. */
  private seqFades(): void {
    this.seqs.forEach((f, seq) => {
      if (!f.ticks) return;
      const ticks = Math.min(2, f.ticks);
      f.volume += ((f.target - f.volume) * ticks) / f.ticks;
      f.ticks -= ticks;
      const v = Math.round(f.volume);
      this.post({ t: "seqVolume", seq, left: v, right: v });
    });
  }

  /** FUN_80034B00: the music's volume (from the option), on every sequence while music plays. */
  private setMusicVolume(volume: number): void {
    this.musicVolume = volume;
    if (this.musicState !== 3) return;
    const v = volume >> 7;
    this.seqs.forEach((f, seq) => {
      Object.assign(f, { volume: v, target: v, ticks: 0 });
      this.post({ t: "seqVolume", seq, left: v, right: v });
    });
  }

  /**
   * Game command 6 (FUN_80034C1C, Aku Aku's mask at its strongest): value >> 8 = 3 pauses the level's music and plays
   * its second sequence once at full volume (when the options leave any sound on); anything else stops it and lets
   * the music go on.
   */
  musicVariant(value: number): void {
    if (this.seqCount < 2 || this.musicState !== 3) return;
    if (value >> 8 !== 3) {
      this.post({ t: "seq", op: "stop", seq: 1 });
      this.post({ t: "seq", op: "replay", seq: 0 });
      this.aku = 0;
    } else {
      const ram = this.ram;
      this.aku = ram.r32(SND.musicOption) === 0 && ram.r32(SND.effectsOption) === 0 ? 0 : 0x3fff;
      this.post({ t: "seq", op: "pause", seq: 0 });
      this.post({ t: "seq", op: "play", seq: 1, loops: 1 });
    }
    // SsSeqSetVol(seq 1, 0x3FFF or 0): libsnd's sequence volume is 0-127, so 0x3FFF is taken as full
    const v = Math.min(0x7f, this.aku);
    const f = this.seqs[1];
    if (f) Object.assign(f, { volume: v, target: v, ticks: 0 });
    this.post({ t: "seqVolume", seq: 1, left: v, right: v });
  }
}
