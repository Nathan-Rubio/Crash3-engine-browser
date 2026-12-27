// WebGL2 view of a Crash 2 level's world geometry with a free-fly camera. Textures are chosen per polygon on the GPU
// as the game's world emitters do (80042548 / 80042818): texture records, animation words driven by g_gameTimer
// (+1 per frame, frame_end 800164AC), and the distance table (8005C724). The world is drawn with the depth buffer
// (CLAUDE.md), not the game's sorted draw lists.
//
// Three cameras (CLAUDE.md), C cycles them:
// - game: Crash 2's camera (gamecamera.ts) following a stand-in for Crash (a white box; WASD/QE move it), drawing only
//   the current zone's worlds as main_loop does (it copies the zone's world records for world_render 80041E5C), on
//   the zone's background (frame_end 8001645C), with the game's projection distance H (focal length H / 192);
// - orbit: behind and above the stand-in, the mouse turns it;
// - free: fly anywhere (WASD/QE, mouse to look, wheel for speed). Orbit and free draw every world of the level.
import { raisedGround, type GroundMaps } from "./ground.ts";
import { LOD_SHIFTS, type Scenery } from "./scenery.ts";
import { TABLE_HEAD, WORLD_STRIDE, type PrimitiveList, type WorldMesh } from "./worldmesh.ts";
import type { GameCamera } from "./gamecamera.ts";
import { PAD, type Player, shrunkProjection } from "./player.ts";
import { G, type LevelCarry } from "./gool/runtime.ts";
import { FAR_KIND, SCREEN_DEPTH, forcedBlend, objectMesh, type ObjectDraw } from "./objmesh.ts";
import { listedTriangles, type DrawLists } from "./slst.ts";
import { coveredIds } from "./twins.ts";
import type { ParticleField } from "./effects.ts";
import type { Ram } from "./ram.ts";
import { drawShadow, shadowPairs } from "./shadow.ts";
import { Surface, SURFACE_STRIDE, type SurfaceDraw } from "./surface.ts";

const FRAME = 1 / 30; // world animation runs on game frames, 30 per second
const NEAR = 30, FAR = 300000;
/** From this screen depth on, what a draw list leaves out is drawn by depth (see slst.ts `under`). */
const FAR_GAPS = 4000;
const FOCAL = 1 / Math.tan((50 * Math.PI) / 360); // 50 degrees of vertical field of view
// The view shows the middle 216 lines of the PS1's 512 x 240 screen at 4:3, as the Crash 1 viewer does
const SCREEN_HALF = 120;
const DRAWN_HALF = 108;

const VERTEX = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2D;
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec3 aDepthPoint;
layout(location = 3) in uint aTexture; // bits 0-11 texture word, 12-13 corner, 14-31 table base (worldmesh.ts)
// the polygon's first vertex; for models (objmesh.ts cutTriangles) x, y: the other corner of a cut edge and how far
// toward it, z: 1 = moved 3 pixels to the right
layout(location = 4) in vec3 aFirst;
uniform mat4 uMatrix;
uniform usampler2D uTable;
uniform uint uTimer;
uniform int uLodShift[32];
uniform bool uModel;   // an object model (objmesh.ts): aTexture bit 30 = no flash colour, bit 31 = one-sided
uniform vec4 uFlash;   // the object's flash colour (0-1) and how far toward it (DPCT by obj+0x26, 80043554)
// the zone's world renderer (Crash 3 80021E94, gamecamera.ts renderSettings): 0 = the default one; 8 = water (setup
// 80041E1C, triangles 80041C64, quads 80041D28, wave 80041B7C, colours 80041CF0 / 80041DD8); 0x8000000 = moving light:
// the same wave, and colours toward a far colour by its sine (80043004, 800428D0 / 800429E4, 80042994 / 80042ADC);
// 0x40 = a pulse, and a fade near the camera (80041E58, 80042648 / 80042764); 0x800004 = dark, two lights (80041E88,
// 80042EF8 / 80042F70). Crash 2's 0x20, 0x100, 0x200, 0x8000 and 0x200000 are gone.
uniform int uRenderer;
uniform ivec2 uWaterArgs;   // property 0x1B8: timer shift, size shift
uniform int uWaterSin[17];  // the game's sine at 0, 64, ..., 1024
uniform uint uWaterColor;   // 80067A10 & 0xFFFFFF (80069118 under flag 8), r in the low byte; 0 = none
uniform ivec3 uFarColor;    // RFC, GFC, BFC as colour bytes
// 0x800004: the two light points 80067700 / 80067708 (y << 16 | x, camera-relative, world units) and their z, all in
// quarters (80041E94-80041EE8), and the camera in quarters (g_cameraPos >> 10; 0 for skies)
uniform ivec4 uDarkLights;
uniform ivec3 uDarkCam;
uniform int uWaveCam;       // for skies (no zone offset): the camera's x + z in world units (scratch 204)
// the raised ground (ground.ts): aFirst.xy is the vertex's place along the polygon's first two sides, in eighths
uniform bool uGround;
uniform int uPulse;         // 0x40's pulse, the IR0 its marked vertices take (80041E58)
uniform int uLodStep;       // 800676E0 (scenery.ts LOD_SHIFTS)
// emitter kinds 3 and 4 (objmesh.ts ModelLight): 0 for the others
uniform int uKind;
uniform int uForce;         // emitter kinds 1, 2 and 7: every polygon in blend mode 1; kind 7's shade: 2
uniform ivec3 uLightRow1;   // light matrix rows 1 and 3 in model space
uniform ivec3 uLightRow3;
uniform ivec3 uLightFar;    // the flash colour bytes (far colour, setup 8004351C)
uniform int uLightAmount;   // obj+0x26, taken off the brightness
uniform ivec4 uSpec[32];    // the highlight table at 8005C650, four bytes to an entry
// render mode 6 (objmesh.ts water): x = 0 off, 1 model height, 2 height after the object's matrix (row in
// uSplitRow); y = the level; z = shift; w = mask. Under the level the colours are (colour >> shift) & mask
uniform ivec4 uSplit;
uniform vec3 uSplitRow;
// an object's ordering-table offset as a depth: the depth test sees it uDepthShift further (objmesh.ts
// order), within the view's near and far planes
uniform float uDepthShift;
uniform float uBeyond;
out vec3 vColor;
flat out int vFlatBlack; // 0x800004: no light reaches the polygon's first vertex and no vertex is marked
out float vBlack;          // 0x200 / 0x40: the near fade left this vertex black (all of them: the polygon is skipped)
out vec3 vSplitColor;
out float vSplitY;
flat out vec3 vFront;       // lit kinds: the polygon's colour seen from the front and from behind
flat out vec3 vBack;
flat out uint vOneSided;
// centroid: the picture is antialiased, and at a polygon's edge the pixel's middle may lie outside it, which would read
// the texel past the polygon's own (hairlines between the tiles of a picture, as in the Universal logo)
centroid out vec2 vUv;
flat out uvec4 vTexture; // page layer + 1 (0 = untextured), colour mode | column << 2, CLUT x, CLUT row
flat out int vBlend;     // 3 = opaque

uint word(uint i) { return texelFetch(uTable, ivec2(int(i & 1023u), int(i >> 10)), 0).r; }

// 80041B7C: the phase is the world x + z in steps of 16 (turned the other way where bit 9 of the sum is set) plus the
// game timer >> shift, 64 steps to a turn; the vertex moves by the game's sine and cosine at that phase, << 16 >> size, in
// quarters of a world unit's scale. level: the table entry read last (its t9), the moving light's IR0
vec2 waterWave(vec3 p, out int level) {
  int sum = int(p.x) + int(p.z) + uWaveCam;
  int a = (sum >> 4) + int(uTimer >> uint(uWaterArgs.x));
  int phase = ((sum >> 4) & 0x20) != 0 ? -a : a;
  int i = phase & 15;
  int s = (uWaterSin[i] << 16) >> uWaterArgs.y;
  int c = (uWaterSin[16 - i] << 16) >> uWaterArgs.y;
  int q = (phase >> 4) & 3;
  ivec2 d = q == 0 ? ivec2(s, c) : q == 1 ? ivec2(c, -s) : q == 2 ? ivec2(-s, -c) : ivec2(-c, s);
  level = (q & 1) == 0 ? uWaterSin[i] : uWaterSin[16 - i];
  return vec2(4 * d);
}

// The GTE's DPCS with sf = 1 (cop2 0x780010): each colour byte moves toward the far colour by IR0 / 4096 (IR0 is the
// 16-bit register: values past 4096 overshoot and are held to 0-255)
vec3 depthCueTo(vec3 rgb, ivec3 far, int ir0) {
  ir0 = (ir0 << 16) >> 16;
  ivec3 c = ivec3(rgb * 255.0 + 0.5);
  ivec3 ir = clamp(far - (c << 4), -0x8000, 0x7fff);
  ivec3 mac = (ir * ir0 + (c << 16)) >> 12;
  return vec3(clamp(mac >> 4, 0, 255)) / 255.0;
}
vec3 depthCue(vec3 rgb, int ir0) { return depthCueTo(rgb, uFarColor << 4, ir0); }

// 0x800004: the distance to a light point as 80042C58 takes it, |dz| + |dy| + |dx|, y and x from the packed words'
// difference (y << 16 | x, so y takes x's borrow), in quarters
int lightDistance(ivec3 r, int point, int z) {
  uint packed = (uint(r.y) << 16) | (uint(r.x) & 0xffffu);
  int d = int(packed - uint(point));
  return abs(r.z - z) + abs(d >> 16) + abs((d << 16) >> 16);
}

// The lit kinds' colour for one side: brightness ((IR1 + 4096) · 7 + 8192) >> 4 (>> 5 behind) less the flash
// amount, held at 0, as IR0 for DPCS from black (RGBC = 0) toward the far colour; plus the highlight
// table[|IR3 >> 3| − 384] (nothing below 384, the last entry past 511; >> 3 behind), each byte held to 255
vec3 litColor(int ir1, int ir3, bool back) {
  uint b = uint((ir1 + 4096) * 7 + 8192) >> (back ? 5u : 4u);
  int ir0 = max(int(b) - uLightAmount, 0);
  ivec3 c = clamp(((uLightFar << 4) * ir0 >> 12) >> 4, 0, 255);
  int t = abs(ir3 >> 3) - 384;
  int spec = t < 0 ? 0 : uSpec[min(t, 127) >> 2][min(t, 127) & 3];
  if (back) spec >>= 3;
  return vec3(min(c + spec, 255)) / 255.0;
}

void main() {
  vec3 position = aPosition;
  vColor = aColor.rgb;
  // world vertices carry y bits 2-3 in the colour's fourth byte (worldmesh.ts)
  uint marks = uModel ? 0u : uint(aColor.a * 255.0 + 0.5);
  int level = 0;
  if (!uModel && (uRenderer == 8 || uRenderer == 0x8000000)) {
    vec2 wave = waterWave(position, level);
    if ((marks & 1u) != 0u) position.xz += wave;
    // 0x8000000: all but y bit 3's vertices go toward the far colour by the wave (80042994)
    if (uRenderer == 0x8000000 && (marks & 2u) == 0u) vColor = depthCue(vColor, level);
    if (uRenderer == 8 && (marks & 2u) != 0u && uWaterColor != 0u)
      vColor = vec3(float(uWaterColor & 255u), float((uWaterColor >> 8) & 255u), float((uWaterColor >> 16) & 255u)) / 255.0;
  }
  // what a draw list leaves out (slst.ts under): only polygons this far away
  if (uBeyond > 0.0 && (uMatrix * vec4(aDepthPoint, 1.0)).w < uBeyond) {
    gl_Position = vec4(0.0, 0.0, 2.0, 1.0);
    return;
  }
  gl_Position = uMatrix * vec4(position, 1.0);
  if (uModel) gl_Position.x += aFirst.z * 3.0 / 256.0 * gl_Position.w; // render mode 8 (8003EA6C), of 512 across
  if (uModel && uDepthShift != 0.0) {
    // pushed past the near plane it stays just inside it (the game's nearest slot is still drawn), unless the vertex
    // itself is nearer than that
    float f = min(max(gl_Position.w + uDepthShift, min(gl_Position.w, ${NEAR + 1}.0)), ${FAR * 0.99}.0);
    gl_Position.z = (${(FAR + NEAR) / (FAR - NEAR)} + ${(-2 * FAR * NEAR) / (FAR - NEAR)} / f) * gl_Position.w;
  }
  vBlack = 0.0;
  if (!uModel && uRenderer == 0x40 && ((marks >> 2) & 1u) != 0u) {
    // 0x40, a polygon with a vertex marked y bit 2 (80042718): those vertices go toward black by the pulse
    if ((marks & 1u) != 0u) vColor = depthCue(vColor, uPulse);
  } else if (!uModel && uRenderer == 0x40 && ((marks >> 6) & 2u) != 0u) {
    // the near fade (80042664), for the other polygons whose first vertex has y bit 3: from depth 332 to 150 (in
    // quarters) toward black by (182 - (depth - 150)) << 5, black nearer; left all black, it is not drawn (80042708)
    int z = clamp(int(gl_Position.w * 0.25), 0, 0xffff) - 150;
    if (182 - z >= 0) vColor = z <= 0 ? vec3(0.0) : depthCue(vColor, (182 - z) << 5);
    if (all(equal(ivec3(vColor * 255.0 + 0.5), ivec3(0)))) vBlack = 1.0;
  }
  vFlatBlack = 0;
  if (!uModel && uRenderer == 0x800004) {
    // the polygon's first vertex picks the lights: one is used only if it is within 2100 quarters of it; then each
    // vertex takes 4 (1300 - distance) from each (held at 0)
    ivec3 first = (ivec3(round(aFirst)) >> 2) - uDarkCam, at = (ivec3(round(aPosition)) >> 2) - uDarkCam;
    bool near1 = lightDistance(first, uDarkLights.x, uDarkLights.y) <= 2100;
    bool near2 = lightDistance(first, uDarkLights.z, uDarkLights.w) <= 2100;
    int light = 4 * ((near1 ? max(1300 - lightDistance(at, uDarkLights.x, uDarkLights.y), 0) : 0)
      + (near2 ? max(1300 - lightDistance(at, uDarkLights.z, uDarkLights.w), 0) : 0));
    // none near and no vertex marked: a flat black polygon, no texture (GPU 0x20 / 0x28, 80042E10)
    if (!near1 && !near2 && ((marks >> 2) & 3u) == 0u) vFlatBlack = 1;
    // y bit 3: 1227 more (409, and the branch's delay slot adds 818); y bit 2 alone: the colour as it is
    if ((marks & 2u) != 0u) light += 1227;
    if ((marks & 3u) != 1u) vColor = light == 0 ? vec3(0.0) : light >= 4096 ? vColor : depthCue(vColor, 4096 - light);
  }
  vOneSided = uModel ? aTexture >> 31 : 0u;
  vSplitY = uSplit.x == 2 ? dot(uSplitRow, aPosition) : aPosition.y;
  vSplitColor = vColor;
  if (uModel && uSplit.x != 0) {
    // 8003FB24: the colour word shifted and masked before the emitter's flash
    uvec3 c = uvec3(aColor.rgb * 255.0 + 0.5);
    uint w = ((c.r | (c.g << 8) | (c.b << 16)) >> uint(uSplit.z)) & uint(uSplit.w);
    vSplitColor = vec3(float(w & 255u), float((w >> 8) & 255u), float((w >> 16) & 255u)) / 255.0;
  }
  if (uModel && uKind < 3 && (aTexture & 0x40000000u) == 0u && uFlash.w != 0.0) {
    vColor = clamp(vColor + (uFlash.rgb - vColor) * uFlash.w, 0.0, 1.0);
    vSplitColor = clamp(vSplitColor + (uFlash.rgb - vSplitColor) * uFlash.w, 0.0, 1.0);
  }
  if (uModel && uKind == 1) vColor *= clamp((gl_Position.w - 3072.0) / 2048.0, 0.0, 1.0); // 8003FA9C
  vFront = vColor;
  vBack = vColor;
  if (uModel && uKind >= 3) {
    // the normal: the colour word's signed bytes << 5, through the light matrix (MVMVA sf = 1, held to 16 bits)
    ivec3 n = ((ivec3(aColor.rgb * 255.0 + 0.5) << 24) >> 24) << 5;
    int ir1 = clamp((uLightRow1.x * n.x + uLightRow1.y * n.y + uLightRow1.z * n.z) >> 12, -0x8000, 0x7fff);
    int ir3 = clamp((uLightRow3.x * n.x + uLightRow3.y * n.y + uLightRow3.z * n.z) >> 12, -0x8000, 0x7fff);
    vFront = litColor(ir1, ir3, false);
    vBack = litColor(ir1, ir3, true);
  }
  uint texture = aTexture & 0xfffu;
  uint corner = (aTexture >> 12) & 3u;
  uint base = uModel ? (aTexture >> 14) & 0xffffu : aTexture >> 14;
  vTexture = uvec4(0u);
  vBlend = uForce != 0 ? uForce : 3;
  vUv = vec2(0.0);
  if (texture == 0u) return;
  // the distance table index: the mean of the three screen depths >> 5 >> the zone's step (past the table: its last entry)
  float depth = max(0.0, (uMatrix * vec4(aDepthPoint, 1.0)).w);
  int shift = uLodShift[clamp((int(depth) >> 5) >> uLodStep, 0, 31)];
  uint animations = base + ${TABLE_HEAD}u;
  uint index = texture & 0x7ffu;
  if ((texture & 0x800u) != 0u) {
    uint w = word(animations + index);
    bool lod = (w & 0x80000000u) != 0u;
    if (!lod) {
      // animated: frame = ((timer >> bits 26-30) + bits 19-25) & bits 12-18, added to the word's own index; with
      // bit 11 set the result names a level-of-detail word, else a texture
      uint frame = ((uTimer >> ((w >> 26) & 31u)) + (w >> 19)) & ((w >> 12) & 0x7fu);
      index = (w + frame) & 0x7ffu;
      if ((w & 0x800u) != 0u) {
        w = word(animations + index);
        lod = true;
      }
    }
    // level of detail: 2 bits of the word picked by the distance shift, added to its index
    if (lod) index = (w & 0x7ffu) + ((w >> uint(shift)) & 3u);
  }
  uint r = animations + word(base) + (index - 1u) * 3u;
  uint r0 = word(r), r1 = word(r + 1u), r2 = word(r + 2u);
  uint clut = r0 >> 16, page = r1 >> 16;
  uint uv = corner == 0u ? r0 & 0xffffu : corner == 1u ? r1 & 0xffffu : corner == 2u ? r2 & 0xffffu : r2 >> 16;
  vUv = vec2(float(uv & 0xffu), float(uv >> 8));
  if (uGround) {
    uint uvs[4] = uint[4](r0 & 0xffffu, r1 & 0xffffu, r2 & 0xffffu, r2 >> 16);
    ivec2 a = ivec2(uvs[corner] & 0xffu, uvs[corner] >> 8);
    ivec2 b = ivec2(uvs[corner + 1u] & 0xffu, uvs[corner + 1u] >> 8), c = ivec2(uvs[corner + 2u] & 0xffu, uvs[corner + 2u] >> 8);
    vUv = vec2((8 * a + int(aFirst.x) * (b - a) + int(aFirst.y) * (c - a)) >> 3);
  }
  if (uModel && aFirst.y != 0.0) {
    uint to = uint(aFirst.x + 0.5);
    uint uv2 = to == 0u ? r0 & 0xffffu : to == 1u ? r1 & 0xffffu : r2 & 0xffffu;
    vUv += floor((vec2(float(uv2 & 0xffu), float(uv2 >> 8)) - vUv) * aFirst.y);
  }
  uint layer = word(base + 2u + ((page >> 10) & 7u));
  vTexture = uvec4(layer, ((page >> 7) & 3u) | ((page & 3u) << 2), (clut & 0x3fu) * 16u, (clut >> 6) & 0x7fu);
  if (uForce == 0) vBlend = int((page >> 5) & 3u);
}`;

// Pages are raw 64 KB chunks, 512 bytes x 128 rows. Like the PS1 GPU: find the texel, then its palette entry.
const FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2DArray;
uniform usampler2DArray uPages;
uniform bool uTextured;
// -1: the solid pass; 0-2: the semi-transparent texels of polygons in that blend mode; 3: everything but subtracting
// texels in one pass, for drawing in the game's order: the alpha is how much of the picture stays under it
uniform int uMode;
uniform bool uFlip;    // a mirrored object: the other winding is the front
// emitter kinds 3 and 4 (4 and 5 in Crash 2): the colour and blending go by the side facing the camera. Polygons whose texture has no
// blend mode (bits 0) are drawn additive from the front, and from behind opaque (kind 3) or subtractive (kind 4);
// with a blend mode they are opaque, and kind 4 drops one-sided ones from behind; kind 3 never culls.
uniform int uKind;
uniform int uForce; // emitter kinds 1, 2 and 7: untextured polygons blend too
uniform ivec4 uSplit;  // render mode 6 (see the vertex shader): the part where level − y >= 0 takes vSplitColor
uniform int uSplitPart; // 1: only the part above the level; 2: only the part under it (each has its own depth shift); 3: the part above, in the under part's colours (a reflection)
flat in int vFlatBlack;
in float vBlack;
flat in vec3 vFront;
in vec3 vSplitColor;
in float vSplitY;
flat in vec3 vBack;
in vec3 vColor;
flat in uint vOneSided;
centroid in vec2 vUv;
flat in uvec4 vTexture;
flat in int vBlend;
out vec4 color;

uint byteAt(int x, int y) { return texelFetch(uPages, ivec3(x & 511, y & 127, int(vTexture.x) - 1), 0).r; }
uint halfAt(int x, int y) { return byteAt(2 * x, y) | (byteAt(2 * x + 1, y) << 8); }

void main() {
  // one-sided model polygons: drawn only from the front (the emitter's NCLIP test, 8003EBC4). After the model's
  // vertex order (objmesh.ts) the front is clockwise in GL's terms, so GL's front-facing side is the one dropped;
  // a mirrored object turns its winding over on screen, and so does the test.
  bool front = gl_FrontFacing == uFlip;
  if (uKind < 3 ? vOneSided != 0u && !front : uKind == 4 && vOneSided != 0u && vBlend != 0 && !front) discard;
  int blend = uKind < 3 ? vBlend : vBlend != 0 ? 3 : front ? 1 : uKind == 4 ? 2 : 3;
  if (vBlack > 0.9999) discard;
  if (uSplitPart != 0 && (float(uSplit.y) - vSplitY >= 0.0) != (uSplitPart == 2)) discard;
  if (vFlatBlack != 0) {
    if (uMode != -1 && uMode != 3) discard; // opaque
    color = vec4(0.0, 0.0, 0.0, uMode == 3 ? 0.0 : 1.0);
    return;
  }
  bool semi = uForce != 0 && vTexture.x == 0u;
  vec3 shade = uKind >= 3 ? (front ? vFront : vBack) : uSplit.x != 0 && (uSplitPart == 3 || float(uSplit.y) - vSplitY >= 0.0) ? vSplitColor : vColor;
  vec3 rgb = shade;
  if (uTextured && vTexture.x != 0u) {
    ivec2 uv = ivec2(floor(vUv + 0.001)) & ivec2(255, 127);
    uint mode = vTexture.y & 3u;
    int column = int(vTexture.y >> 2) * 64;
    uint px;
    if (mode == 0u) {
      uint index = (halfAt(column + (uv.x >> 2), uv.y) >> uint((uv.x & 3) * 4)) & 15u;
      px = halfAt(int(vTexture.z + index), int(vTexture.w));
    } else if (mode == 1u) {
      px = halfAt(int(vTexture.z + byteAt(column * 2 + uv.x, uv.y)), int(vTexture.w));
    } else {
      px = halfAt(column + uv.x, uv.y);
    }
    if (px == 0u) discard; // colour 0 is see-through
    semi = blend != 3 && (px & 0x8000u) != 0u; // only texels with the top bit set are blended
    rgb = vec3(px & 31u, (px >> 5) & 31u, (px >> 10) & 31u) / 31.0 * shade * (255.0 / 128.0);
  }
  if (uMode == 3) {
    if (semi && blend == 2) discard;
    rgb = min(rgb, 1.0);
    color = !semi ? vec4(rgb, 0.0) : blend == 0 ? vec4(rgb * 0.5, 0.5) : vec4(rgb, 1.0);
    return;
  }
  if (uMode < 0 ? semi : !semi || blend != uMode) discard;
  color = vec4(min(rgb, 1.0), 1.0);
}`;

// The sea and the flying levels' ground (surface.ts): the same texel lookup, with the CLUT and page words in each corner
const SURFACE_VERTEX = `#version 300 es
layout(location = 0) in vec3 aAt;
layout(location = 1) in vec4 aColor;
layout(location = 2) in vec4 aTexture;
uniform mat4 uMatrix;
uniform float uNearer;
out vec3 vColor;
centroid out vec2 vUv;
flat out ivec2 vWords;
void main() {
  gl_Position = uMatrix * vec4(aAt, 1.0);
  vColor = aColor.rgb;
  vUv = aTexture.xy;
  vWords = ivec2(aTexture.zw);
  float w = gl_Position.w - uNearer;
  if (uNearer > 0.0 && w > ${NEAR}.0) gl_Position.z = (${(FAR + NEAR) / (FAR - NEAR)} + ${(-2 * FAR * NEAR) / (FAR - NEAR)} / w) * gl_Position.w;
}`;
const SURFACE_FRAGMENT = `#version 300 es
precision highp float;
precision highp int;
precision highp usampler2DArray;
uniform usampler2DArray uPages;
uniform int uLayer, uPass; // -1 opaque, 0-3 the blend mode, 4 untextured
uniform bool uTextured;
in vec3 vColor;
centroid in vec2 vUv;
flat in ivec2 vWords;
out vec4 color;
uint byteAt(int x, int y) { return texelFetch(uPages, ivec3(x & 511, y & 127, uLayer), 0).r; }
uint halfAt(int x, int y) { return byteAt(2 * x, y) | (byteAt(2 * x + 1, y) << 8); }
void main() {
  if (uPass == 4) { color = vec4(vColor, 1.0); return; }
  vec3 rgb = vColor;
  bool semi = true;
  if (uTextured) {
    ivec2 uv = ivec2(floor(vUv + 0.001)) & ivec2(255, 127);
    int column = (vWords.y & 3) * 64, mode = (vWords.y >> 7) & 3;
    int palette = (vWords.x & 63) * 16, row = (vWords.x >> 6) & 127;
    uint px = mode == 0 ? halfAt(palette + int((halfAt(column + (uv.x >> 2), uv.y) >> uint((uv.x & 3) * 4)) & 15u), row)
      : mode == 1 ? halfAt(palette + int(byteAt(column * 2 + uv.x, uv.y)), row) : halfAt(column + uv.x, uv.y);
    if (px == 0u) discard;
    semi = (px & 0x8000u) != 0u;
    rgb = min(vec3(px & 31u, (px >> 5) & 31u, (px >> 10) & 31u) / 31.0 * vColor * (255.0 / 128.0), 1.0);
  }
  if (uPass < 0 || !semi) color = vec4(rgb, 0.0);
  else color = uPass == 0 ? vec4(rgb * 0.5, 0.5) : uPass == 3 ? vec4(rgb * 0.25, 1.0) : vec4(rgb, 1.0);
}`;

export interface WorldLevel {
  /** Every world (WGEO) of the level by entry ID; sky domes are drawn around the camera, before the others. */
  worlds: Map<number, { mesh: WorldMesh; sky: boolean; scenery: Scenery }>;
  /** Raw 64 KB texture chunks, by layer. */
  pages: Uint8Array[];
  /** Where the level starts (the first spawn record): world units. */
  start: [number, number, number];
  /** The game camera, started on the spawn record's zone and path; null if the game's program file was not given. */
  camera: GameCamera | null;
  /** Crash himself (the level's GOOL objects); null without the program file or a player entity: then a stand-in. */
  player: Player | null;
  /** TPAG EID -> layer in `pages`, for object models. */
  layers: Map<number, number>;
  /** The polygons the game draws from each point of a camera path. */
  lists: DrawLists;
}

/** Object meshes kept between frames (one per frame, in-between frame and model), least recently used dropped. */
const OBJECT_MESHES = 600;

export type CameraMode = "game" | "orbit" | "free";
export const CAMERA_MODES: CameraMode[] = ["game", "orbit", "free"];
const CHASE_DISTANCE = 1600, CHASE_HEIGHT = 500;

// Keys → pad bits (keyboard layout codes, so they sit in the same place on any layout), as on the Crash 1 page. Crash
// 2's own script (WillC) crouches and slides on R1 or circle and spins on square: E is R1, as Q / E are L1 / R1 there.
const KEY_PAD: Record<string, number> = {
  ArrowUp: PAD.up, KeyW: PAD.up, ArrowDown: PAD.down, KeyS: PAD.down, ArrowLeft: PAD.left, KeyA: PAD.left,
  ArrowRight: PAD.right, KeyD: PAD.right, Space: PAD.cross, KeyK: PAD.cross, ShiftLeft: PAD.square,
  ShiftRight: PAD.square, KeyJ: PAD.square, KeyL: PAD.circle, KeyI: PAD.triangle, KeyQ: PAD.l1, KeyE: PAD.r1,
  Enter: PAD.start, Backspace: PAD.select,
};
// Gamepad buttons in the Gamepad API's "standard" mapping (an Xbox pad: A, B, X, Y, LB, RB, LT, RT, View, Menu, the
// stick presses, then the D-pad) → pad bits
const GAMEPAD_PAD = [
  PAD.cross, PAD.circle, PAD.square, PAD.triangle, PAD.l1, PAD.r1, PAD.l2, PAD.r2, PAD.select, PAD.start, 0, 0,
  PAD.up, PAD.down, PAD.left, PAD.right,
];
/** The first connected gamepad, if any. */
const gamepad = () => (navigator.getGamepads?.() ?? []).find((g) => g?.connected) ?? null;
const WALK = 1200; // the stand-in's speed, world units per second

interface Gpu {
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  table: WebGLTexture;
  groups: WorldMesh["groups"];
  primitives?: PrimitiveList;
  pieces?: Int32Array;
  triangles?: number;
  waved?: Uint8Array;
  twins?: WorldMesh["twins"];
  /**
   * A world's triangles in the game's current draw list: the vertex indices, by group; and that list. `waves`: without
   * the polygons drawWaves draws.
   */
  listed?: Listed;
  /** The same for what goes under that list's gaps (slst.ts `under`). */
  under?: Listed;
  /** Those of `under` that are other halves of listed quads. */
  halves?: Listed;
  /** What the list covers with another polygon in the same place (twins.ts), not in `listed`. */
  covered?: Listed;
}

type Kept = "listed" | "under" | "halves" | "covered";
interface Listed { buffer: WebGLBuffer; groups: WorldMesh["groups"]; list: Uint16Array; world: number }

/** The depth whose polygons go in ordering-table slot `slot` (1904 − the mean depth / 32; Crash 3 80041744, 8003CB24), within the view's planes. */
const slotDepth = (slot: number) => Math.max(NEAR + 1, Math.min(FAR * 0.99, slot <= 0 ? FAR : (1904 - slot) * 32));

/**
 * The slot of a polygon whose three depths sum to 0: obj+0x118 + 1904 for models and sprites (8003DC88), obj+0x118 +
 * 0x800 − H / 2 for text (80018900).
 */
const slotBase = (d: ObjectDraw, h: number) => d.order + (d.text ? 0x800 - (h >> 1) : 1904);
/**
 * How many slots nearer than slotBase a polygon goes, its three depths adding up to `sum`: their mean / 32 for sprites and
 * models (Crash 3 8003CB24, 8003D5D8), with models in screen space at 16 times the depth they are drawn at here; all three
 * / 32 for text (800192F8).
 */
const slotsOff = (d: ObjectDraw, sum: number) =>
  Math.floor(d.text ? sum / 32 : (sum * (d.screen && !d.quads ? SCREEN_DEPTH : 1)) / 96);
/** A slot as the emitters hold it (8003EBEC-8003EC64, 80018924). */
const holdSlot = (slot: number) => Math.max(0, Math.min(LAST_SLOT, slot));
/**
 * The nearest slot. frame_end's fade and the pause's black borders go in it too (FUN_80016B08, FUN_80016C58: they link
 * at +8212 of the frame's buffer, whose table starts at +24), after everything else, so they are drawn under what it
 * already holds: the ending's credits (obj+0x118 = 8000) go on over the black screen.
 */
export const LAST_SLOT = 2047;

/** The slot of a screen-space draw, all of it at SZ = H. */
export const screenSlot = (d: ObjectDraw, h: number) => holdSlot(slotBase(d, h) - slotsOff(d, 3 * h));

/**
 * Screen-space draws from the back to the front, as the game's ordering table puts them over each other: they lie at
 * the projection plane (SZ = H), so obj+0x118 alone sets the slot. Those in one slot: the first one added ends on top,
 * and text is added at once as the objects update, before the queue of models and sprites, which is walked from the
 * last one queued (see drawOrdered).
 */
function screenOrder(draws: ObjectDraw[], h: number): ObjectDraw[] {
  const slot = (d: ObjectDraw) => screenSlot(d, h);
  return [...draws.filter((d) => !d.text), ...draws.filter((d) => d.text).reverse()].sort((a, b) => slot(a) - slot(b));
}

export class WorldView {
  textured = true;
  /** The zones' world renderers (Crash 3 80021E94); off: the default one everywhere. */
  effects = true;
  /** The highlight table (uSpec) is sent once: it is the executable's, the same in every level. */
  private specLoaded = false;
  readonly position = [0, 0, 0];
  yaw = 0;
  pitch = 0;
  roll = 0;
  speed = 3000; // world units per second
  cameraMode: CameraMode = "free";
  /** The game page: C does not change the camera. */
  lockCamera = false;
  /** Holds the game where it is (the game page's menu); the last frame stays on screen. */
  frozen = false;
  /** Called when C changes the camera. */
  onModeChange: (() => void) | null = null;
  /**
   * main_loop's level switch: the level asks for another one, with what it carries there. Until the page loads it
   * (or when it cannot), the view stops running the level.
   */
  onLevelChange: ((level: number, carry: LevelCarry) => void) | null = null;
  /** The level asked for, while the page has not loaded it yet. */
  levelAsked: number | null = null;
  /** The stand-in for Crash: x.8, as the game keeps positions. */
  readonly target = [0, 0, 0];
  private camera: GameCamera | null = null;
  private player: Player | null = null;
  /** The pad bits held from the keyboard and the gamepad (game and orbit cameras with Crash), read each game frame. */
  private held = 0;
  private marker: Gpu | null = null;
  private readonly canvas: HTMLCanvasElement;
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly uniforms: Record<string, WebGLUniformLocation | null> = {};
  private pages: WebGLTexture | null = null;
  private worlds = new Map<number, Gpu & { sky: boolean; scenery: Scenery }>();
  private objectMeshes = new Map<string, Gpu>();
  private lists: DrawLists | null = null;
  private layers = new Map<number, number>();
  /** Draw the objects (models) the runtime queued this frame. */
  objectsShown = true;
  /** The jetpack's up and down (jetpack.ts), and what to do when the player changes it in the game's own Options. */
  onJetpackChange: ((direct: boolean) => void) | null = null;
  private direct: boolean | null = null;

  set jetpackDirect(on: boolean) {
    this.direct = on;
    if (this.player) this.player.jetpackDirect = on;
  }
  private start: [number, number, number] = [0, 0, 0];
  private timer = 0;
  private pending = 0;
  private lastTime = 0;
  private readonly keys = new Set<string>();
  /** Keys pressed since the last game frame, so a tap shorter than a frame still counts (as on the Crash 1 page). */
  private readonly tapped = new Set<string>();

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext("webgl2", { alpha: false });
    if (!gl) throw new Error("this browser has no WebGL2");
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "shader");
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "link");
    this.program = program;
    for (const name of ["uMatrix", "uTable", "uTimer", "uLodShift", "uPages", "uTextured", "uMode", "uModel", "uFlash", "uFlip", "uKind", "uForce", "uSplit", "uSplitRow", "uSplitPart", "uDepthShift", "uLightRow1", "uLightRow3", "uLightFar", "uLightAmount", "uSpec",
      "uRenderer", "uWaterArgs", "uWaterSin", "uWaterColor", "uFarColor", "uDarkLights", "uDarkCam",
      "uWaveCam", "uBeyond", "uPulse", "uLodStep", "uGround"]) {
      this.uniforms[name] = gl.getUniformLocation(program, name);
    }
    this.addControls();
    requestAnimationFrame(this.frame);
  }

  load(level: WorldLevel): void {
    this.levelAsked = null;
    const gl = this.gl;
    for (const w of this.worlds.values()) this.release(w);
    this.worlds.clear();
    for (const m of this.objectMeshes.values()) this.release(m);
    this.objectMeshes.clear();
    this.layers = level.layers;
    this.lists = level.lists;
    gl.deleteTexture(this.pages);
    for (const [eid, w] of level.worlds) this.worlds.set(eid, { ...this.upload(w.mesh), sky: w.sky, scenery: w.scenery });
    this.marker ??= this.upload(markerMesh());
    this.camera = level.camera;
    this.player = level.player;
    const ram = level.player?.runtime.ram;
    this.surface = ram ? Surface.of(level.player!.runtime.nsf, ram.r32(ram.r32(G.levelHeader) + 8)) : null;
    if (this.player) this.player.jetpackDirect = this.direct;
    this.pages = this.texture(gl.TEXTURE_2D_ARRAY);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8UI, 512, 128, Math.max(1, level.pages.length));
    level.pages.forEach((page, i) => {
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, 512, 128, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, page.subarray(0, 0x10000));
    });
    this.start = level.start;
    this.gameFrame += 3; // the last level's pictures are not drawn over
    this.toStart();
  }

  /** Back to the level's start, looking along -z, a little down; the stand-in and the game camera too. */
  toStart(): void {
    this.levelAsked = null;
    const [x, y, z] = this.start;
    this.position.splice(0, 3, x, y + 900, z + 2400);
    this.yaw = 0;
    this.pitch = -0.3;
    this.roll = 0;
    this.target.splice(0, 3, ...this.start.map((v) => Math.round(v * 256)));
    // the player's restart starts the game camera again too, feeding its spawn lists to the new runtime
    if (!this.player) this.camera?.restart();
    if (this.player) {
      this.player.restart();
      this.target.splice(0, 3, ...this.player.position());
    }
  }

  /** The game and orbit cameras need the game camera (the game's program file). */
  hasGameCamera(): boolean {
    return !!this.camera;
  }

  setCameraMode(mode: CameraMode): void {
    if (mode !== "free" && !this.camera) mode = "free";
    this.cameraMode = mode;
    this.roll = 0;
    if (mode === "orbit") this.pitch = Math.max(-1.4, Math.min(0.3, this.pitch));
  }

  /** Whether Crash himself is in the view (else the white box stands in for him). */
  hasPlayer(): boolean {
    return !!this.player;
  }

  /** Crash's state and position (for the status line). */
  playerInfo(): string {
    return this.player?.info() ?? "";
  }

  /** What the game camera shows: zone, path, progress, mode (for the status line). */
  cameraInfo(): string {
    const c = this.camera;
    if (!c?.zone || !c.path) return "";
    return `zone ${c.zone.name}, camera path ${c.path.index} (mode ${c.mode}) at ${(c.progress / 256).toFixed(2)} of ${c.path.points - 1}`;
  }

  private release(mesh: Gpu | null): void {
    if (!mesh) return;
    this.gl.deleteVertexArray(mesh.vao);
    this.gl.deleteBuffer(mesh.buffer);
    if (mesh.listed) this.gl.deleteBuffer(mesh.listed.buffer);
    if (mesh.under) this.gl.deleteBuffer(mesh.under.buffer);
    this.gl.deleteTexture(mesh.table);
  }

  private texture(target: number): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(target, texture);
    gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return texture;
  }

  private upload(mesh: WorldMesh): Gpu {
    const gl = this.gl;
    const { vao, buffer } = this.vertices();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
    const table = this.texture(gl.TEXTURE_2D);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32UI, 1024, mesh.table.length / 1024, 0, gl.RED_INTEGER, gl.UNSIGNED_INT, mesh.table);
    return { vao, buffer, table, groups: mesh.groups, primitives: mesh.primitives, pieces: mesh.pieces, triangles: mesh.triangles, waved: mesh.waved, twins: mesh.twins };
  }

  /** An empty vertex buffer in the world mesh's layout. */
  private vertices(): { vao: WebGLVertexArrayObject; buffer: WebGLBuffer } {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    const buffer = gl.createBuffer()!;
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    for (let i = 0; i < 5; i++) gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, WORLD_STRIDE, 0);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, WORLD_STRIDE, 12);
    gl.vertexAttribPointer(2, 3, gl.FLOAT, false, WORLD_STRIDE, 16);
    gl.vertexAttribIPointer(3, 1, gl.UNSIGNED_INT, WORLD_STRIDE, 28);
    gl.vertexAttribPointer(4, 3, gl.FLOAT, false, WORLD_STRIDE, 32);
    gl.bindVertexArray(null);
    return { vao, buffer };
  }

  private groundVertices: { vao: WebGLVertexArrayObject; buffer: WebGLBuffer } | null = null;

  /**
   * The mound over Crash while he digs (ground.ts), over the flat ground of the same polygons: the game puts those 40
   * depth slots further back (80046870), here a small offset toward the camera does.
   */
  private drawGround(maps: GroundMaps, matrix: Float32Array, worlds: (Gpu & { sky: boolean; scenery: Scenery })[], list: Uint16Array | null, order: number[]): void {
    const gl = this.gl;
    this.groundVertices ??= this.vertices();
    const depth = (x: number, y: number, z: number) => matrix[3] * x + matrix[7] * y + matrix[11] * z + matrix[15];
    gl.uniform1i(this.uniforms.uGround, 1);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(-1, -4);
    for (const world of worlds) {
      if (world.sky) continue;
      const place = list ? order.findIndex((eid) => this.worlds.get(eid) === world) : 0;
      const polys = list ? new Set([...list].filter((id) => id >> 13 === place).map((id) => (id & 0x7ff) + ((id >> 11) & 3 ? world.triangles ?? 0 : 0)))
        : world.scenery.polys.keys();
      const data = raisedGround(world.scenery, maps, polys, depth, this.distance());
      if (!data.byteLength) continue;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.groundVertices.buffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
      const none: [number, number] = [0, 0];
      this.draw({ ...this.groundVertices, table: world.table, groups: [none, none, none, none, [0, data.byteLength / WORLD_STRIDE]] }, matrix);
    }
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.uniform1i(this.uniforms.uGround, 0);
  }

  private addControls(): void {
    const c = this.canvas;
    c.tabIndex = 0;
    c.addEventListener("keydown", (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.code === "Tab") return;
      if (e.code === "KeyC" && !e.repeat && !this.lockCamera) {
        this.setCameraMode(CAMERA_MODES[(CAMERA_MODES.indexOf(this.cameraMode) + 1) % CAMERA_MODES.length]);
        this.onModeChange?.();
      }
      this.keys.add(e.code);
      this.tapped.add(e.code);
      e.preventDefault();
    });
    c.addEventListener("keyup", (e) => this.keys.delete(e.code));
    c.addEventListener("blur", () => {
      this.keys.clear();
      this.tapped.clear();
    });
    c.addEventListener("pointerdown", (e) => c.setPointerCapture(e.pointerId));
    c.addEventListener("pointermove", (e) => {
      if (!c.hasPointerCapture(e.pointerId) || this.cameraMode === "game") return;
      this.yaw -= e.movementX * 0.004;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - e.movementY * 0.004));
    });
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const step = e.deltaY < 0 ? 1.2 : 1 / 1.2;
      this.speed = Math.max(200, Math.min(50000, this.speed * step));
    }, { passive: false });
  }

  /** The view's axes; roll turns right and up about forward (as the Crash 1 viewer does it). */
  private axes() {
    const [sy, cy, sp, cp] = [Math.sin(this.yaw), Math.cos(this.yaw), Math.sin(this.pitch), Math.cos(this.pitch)];
    const right = [cy, 0, -sy], up = [sy * sp, cp, cy * sp], forward = [-cp * sy, sp, -cp * cy];
    if (!this.roll) return { right, up, forward };
    const [sz, cz] = [Math.sin(this.roll), Math.cos(this.roll)];
    return { right: right.map((v, i) => cz * v + sz * up[i]), up: up.map((v, i) => cz * v - sz * right[i]), forward };
  }

  private move(seconds: number): void {
    const key = (plus: string, minus: string) => Number(this.keys.has(plus)) - Number(this.keys.has(minus));
    const fast = this.keys.has("ShiftLeft") ? 4 : 1;
    const ahead = key("KeyW", "KeyS");
    const side = key("KeyD", "KeyA");
    const lift = key("KeyE", "KeyQ");
    if (this.cameraMode === "free") {
      const { right, forward } = this.axes();
      const step = this.speed * seconds * fast;
      for (let i = 0; i < 3; i++) this.position[i] += (forward[i] * ahead + right[i] * side) * step;
      this.position[1] += lift * step;
      return;
    }
    if (this.player) {
      // the pad is read each game frame (buttons); the right stick turns the orbit camera, as on the Crash 1 page
      const pad = gamepad();
      if (pad && this.cameraMode === "orbit") {
        const [, , x = 0, y = 0] = pad.axes;
        if (Math.abs(x) > 0.2) this.yaw -= x * 2.5 * seconds;
        if (Math.abs(y) > 0.2) this.pitch -= y * 1.5 * seconds;
      }
      return;
    }
    // the stand-in walks on the ground plane relative to where the view looks
    const step = WALK * 256 * seconds * fast;
    const [sy, cy] = [Math.sin(this.yaw), Math.cos(this.yaw)];
    this.target[0] += Math.round((-sy * ahead + cy * side) * step);
    this.target[2] += Math.round((-cy * ahead - sy * side) * step);
    this.target[1] += Math.round(lift * step);
  }

  /**
   * The pad bits for this game frame: the keys held or tapped since the last frame (KEY_PAD), and the first gamepad's
   * buttons (GAMEPAD_PAD) with its left stick as the D-pad. The game reads analog sticks itself (pad_update 800158E0,
   * pad types 'S' / 's'), which is not ported: the stick only presses the D-pad here.
   */
  private buttons(): number {
    let bits = 0;
    for (const code of this.keys) bits |= KEY_PAD[code] ?? 0;
    for (const code of this.tapped) bits |= KEY_PAD[code] ?? 0;
    this.tapped.clear();
    const pad = gamepad();
    if (pad) {
      pad.buttons.forEach((b, i) => {
        if (b.pressed) bits |= GAMEPAD_PAD[i] ?? 0;
      });
      const [x = 0, y = 0] = pad.axes;
      if (y < -0.5) bits |= PAD.up;
      if (y > 0.5) bits |= PAD.down;
      if (x < -0.5) bits |= PAD.left;
      if (x > 0.5) bits |= PAD.right;
    }
    return bits;
  }

  /** One game frame of the game camera, then the view from it (game) or behind the stand-in (orbit). */
  private follow(frames: number): void {
    const cam = this.camera;
    if (!cam || this.cameraMode === "free") {
      this.timer += frames;
      return;
    }
    for (let i = 0; i < frames && this.levelAsked === null; i++) {
      // main_loop's pause first (Start), then its level switch (80011A6C): the page loads the level asked for, with
      // what this one carries
      if (this.player) this.held = this.buttons();
      this.player?.pauseCheck();
      // the world's animated textures run on g_gameTimer, which frame_end holds while paused
      if (!this.player?.paused) this.timer++;
      const change = this.player?.levelChange();
      if (change) {
        this.levelAsked = change.level;
        this.onLevelChange?.(change.level, change.carry);
        break;
      }
      // main_loop's order: camera_update on Crash's last position (while g_updateMask has 2: Crash's deaths clear
      // it, so the camera stays put), then gool_update_all (Crash moves)
      const runs = !this.player || this.player.cameraFollows;
      if (runs) cam.update(this.player ? this.player.cameraTarget() : this.target, this.held);
      if (this.player) {
        this.player.frame(this.held, cam.zone?.eid ?? null, cam.steerYaw, cam, runs ? cam.gameMode : null);
        const direct = this.player.jetpackDirect;
        if (direct !== null && direct !== this.direct) {
          this.direct = direct;
          this.onJetpackChange?.(direct);
        }
        this.target.splice(0, 3, ...this.player.position());
        this.gameFrame++;
        // a picture the next frames are drawn over (no background fill: the pause screen) has to be drawn
        const { filled, fillsNext } = this.player.picture;
        if (this.cameraMode === "game" && i + 1 < frames && !(filled && fillsNext)) {
          this.fromGameCamera(cam);
          this.render();
        }
      }
    }
    if (this.cameraMode === "game") {
      this.fromGameCamera(cam);
      return;
    }
    this.pitch = Math.max(-1.4, Math.min(0.3, this.pitch));
    const { forward } = this.axes();
    for (let i = 0; i < 3; i++) this.position[i] = this.target[i] / 256 + (i === 1 ? CHASE_HEIGHT : 0) - forward[i] * CHASE_DISTANCE;
  }

  private fromGameCamera(cam: GameCamera): void {
    cam.position.forEach((v, i) => (this.position[i] = v / 256));
    [this.pitch, this.yaw, this.roll] = cam.rotation.map((a) => ((((a << 20) >> 20)) / 2048) * Math.PI);
  }

  /** Focal length (vertical, for a 4:3 view): the game camera's H / 192, else 50 degrees. */
  private focal(): number {
    return this.cameraMode === "game" && this.camera ? this.distance() / 192 : FOCAL;
  }

  /** How far the pause has shrunk the picture being drawn (g[73], FUN_80016C58): the game camera's only. */
  private shift(): number {
    return this.cameraMode === "game" && this.camera && this.player ? this.player.picture.shift : 0;
  }

  /** The projection distance H the frame was drawn with (80060884). */
  private distance(): number {
    return shrunkProjection(this.camera?.projection ?? 0x120, this.shift());
  }

  /**
   * FUN_80016C58's drawing offset, 12.5 pixels left and 7.5 up a step (of 512 x 240, rounded down), as fractions of
   * the half picture.
   */
  private offset(): [number, number] {
    const n = this.shift();
    return [-Math.floor((100 * n) / 8) / 256, Math.floor((60 * n) / 8) / DRAWN_HALF];
  }

  /** Projection times view; `eye` is the zero vector for the sky, which stays centred on the camera. */
  /** The projection alone, for points already in camera space (x right, y up, z forward). */
  private projection(): Float32Array {
    const f = this.focal();
    const a = (FAR + NEAR) / (FAR - NEAR);
    const b = (-2 * FAR * NEAR) / (FAR - NEAR);
    const [dx, dy] = this.offset();
    return new Float32Array([(f * 3) / 4, 0, 0, 0, 0, (f * SCREEN_HALF) / DRAWN_HALF, 0, 0, dx, dy, a, 1, 0, 0, b, 0]);
  }

  private matrix(eye: number[]): Float32Array {
    const { right, up, forward } = this.axes();
    const dot = (a: number[]) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
    const f = this.focal();
    const sx = (f * 3) / 4;
    const fy = (f * SCREEN_HALF) / DRAWN_HALF;
    const a = (FAR + NEAR) / (FAR - NEAR);
    const b = (-2 * FAR * NEAR) / (FAR - NEAR);
    const m = new Float32Array(16);
    for (let i = 0; i < 3; i++) m.set([right[i] * sx, up[i] * fy, forward[i] * a, forward[i]], i * 4);
    m.set([-dot(right) * sx, -dot(up) * fy, -dot(forward) * a + b, -dot(forward)], 12);
    const [dx, dy] = this.offset();
    for (let i = 0; i < 16; i += 4) {
      m[i] += dx * m[i + 3];
      m[i + 1] += dy * m[i + 3];
    }
    return m;
  }

  private readonly frame = (time: number): void => {
    requestAnimationFrame(this.frame);
    const seconds = Math.min(0.1, (time - this.lastTime) / 1000);
    this.lastTime = time;
    if (!this.frozen) {
      this.move(seconds);
      let frames = 0;
      for (this.pending += seconds; this.pending >= FRAME; this.pending -= FRAME) frames++;
      this.follow(frames);
    }
    if (this.canvas.clientWidth && this.canvas.clientHeight) this.render();
  };

  /**
   * Keeps a world to the polygons of the game's draw list (slst.ts), as world_render does; the depth buffer still
   * orders them. `world`: its place in the zone's world records. `as`: the game's list, or what goes under its gaps.
   */
  private keepListed(mesh: Gpu, list: Uint16Array, world: number, as: Kept = "listed"): void {
    const kept = mesh[as];
    if (!mesh.pieces || (kept?.list === list && kept.world === world)) return;
    const gl = this.gl;
    const triangles = mesh.triangles ?? 0;
    let ids = list;
    if (mesh.twins?.size && (as === "listed" || as === "covered")) {
      const covered = coveredIds(list, world, triangles, mesh.twins);
      if (as === "covered") ids = covered;
      else if (covered.length) ids = list.filter((id) => !covered.includes(id));
    } else if (as === "covered") ids = new Uint16Array(0);
    const firsts = listedTriangles(ids, world, mesh.pieces, triangles);
    const buffer = kept?.buffer ?? gl.createBuffer()!;
    gl.bindVertexArray(mesh.vao);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(firsts.flatMap((v) => [v, v + 1, v + 2])), gl.DYNAMIC_DRAW);
    let at = 0;
    const groups = mesh.groups.map(([first, count]): [number, number] => {
      const start = at;
      while (at < firsts.length && firsts[at] < first + count) at++;
      return [3 * start, 3 * (at - start)];
    });
    mesh[as] = { buffer, groups, list, world };
  }

  /**
   * `listed`: only the triangles keepListed kept, or those under them. `part`: only the solid or the see-through texels. The
   * see-through texels do not write depth, so whatever is solid behind them has to be in the picture first.
   */
  private draw(mesh: Gpu, matrix: Float32Array, listed: boolean | Kept = false, part: "both" | "solid" | "blended" = "both"): void {
    const kept = typeof listed === "string" ? mesh[listed]! : listed ? mesh.listed! : null;
    if (part === "blended" && [0, 1, 2, 4].every((g) => !(kept ?? mesh).groups[g][1])) return;
    const gl = this.gl;
    const u = this.uniforms;
    gl.bindVertexArray(mesh.vao);
    if (kept) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, kept.buffer);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, mesh.table);
    gl.uniformMatrix4fv(u.uMatrix, false, matrix);
    const group = (g: number) => {
      const [first, count] = (kept ?? mesh).groups[g];
      if (!count) return;
      if (listed) gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 4 * first);
      else gl.drawArrays(gl.TRIANGLES, first, count);
    };
    // solid texels of everything, then each blend mode's see-through texels over them, depth-tested, not written
    if (part !== "blended") {
      gl.disable(gl.BLEND);
      gl.depthMask(true);
      gl.uniform1i(u.uMode, -1);
      for (let g = 0; g < 5; g++) group(g);
    }
    if (part === "solid") return;
    gl.enable(gl.BLEND);
    gl.depthMask(false);
    gl.blendColor(0, 0, 0, 0.5);
    for (const mode of [0, 1, 2]) {
      if (mode === 0) {
        gl.blendFunc(gl.CONSTANT_ALPHA, gl.CONSTANT_ALPHA);
        gl.blendEquation(gl.FUNC_ADD);
      } else gl.blendFunc(gl.ONE, gl.ONE);
      if (mode === 2) gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
      gl.uniform1i(u.uMode, mode);
      group(mode);
      group(4);
    }
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
  }

  /**
   * The models and sprites of the objects the runtime drew this frame; true if Crash was among them. "solid" and
   * "blended" are the objects in the world, their see-through texels from the farthest ordering-table slot to the
   * nearest; "screen" those in screen space, but for "last", those in the last slot, which the fade does not cover.
   */
  private drawObjects(view: Float32Array, all: ObjectDraw[], what: "reflections" | "solid" | "blended" | "screen" | "last"): boolean {
    const h = this.distance();
    const reflections = what === "reflections";
    let draws: ObjectDraw[];
    if (reflections) draws = all.filter((d) => d.mirror !== null);
    else if (what === "screen" || what === "last") {
      draws = screenOrder(all.filter((d) => d.screen && (screenSlot(d, h) === LAST_SLOT) === (what === "last")), h);
    }
    else {
      draws = all.filter((d) => !d.screen);
      if (what === "blended") {
        const { forward } = this.axes();
        const slot = (d: ObjectDraw) => slotBase(d, h)
          - slotsOff(d, 3 * forward.reduce((n, f, a) => n + f * (d.matrix[12 + a] - this.position[a]), 0));
        draws = draws.map((d) => ({ d, slot: slot(d) })).sort((a, b) => a.slot - b.slot).map(({ d }) => d);
      }
    }
    if (!draws.length) return false;
    const gl = this.gl;
    const u = this.uniforms;
    gl.uniform1i(u.uModel, 1);
    let crash = false;
    for (const d of draws) {
      const mesh = this.objectGpu(d);
      this.setObject(d, reflections);
      const matrix = this.objectMatrix(d, view, reflections);
      // the ordering-table offset against the world and the other objects: b slots nearer is 32·b of depth (the
      // mean depth / 32). The part under the water (mode 6) and the reflection (mode 12) have an offset of their own
      const part = what === "solid" || what === "blended" ? what : "both";
      const under = d.under ?? d.order;
      const drawAt = (order: number) => {
        gl.uniform1f(u.uDepthShift, -32 * (slotBase(d, h) - d.order + order - 1904));
        this.draw(mesh, matrix, false, part);
      };
      if (d.mirror !== null) {
        // modes 14 and 30: only what is above the water, and that again upside down (Crash 3 800409B4)
        gl.uniform1i(u.uSplitPart, reflections ? 3 : 1);
        drawAt(reflections ? under : d.order);
        gl.uniform1i(u.uSplitPart, 0);
      } else if (d.water && under !== d.order) {
        gl.uniform1i(u.uSplitPart, 1);
        drawAt(d.order);
        gl.uniform1i(u.uSplitPart, 2);
        drawAt(under);
        gl.uniform1i(u.uSplitPart, 0);
      } else drawAt(d.order);
      gl.uniform1f(u.uDepthShift, 0);
      if (d.obj === this.player?.object) crash = true;
    }
    this.endObjects();
    return crash;
  }

  /** The sea or the flying levels' ground (surface.ts); null in the other levels. */
  private surface: Surface | null = null;
  private surfaceProgram: { program: WebGLProgram; vao: WebGLVertexArrayObject; buffer: WebGLBuffer } | null = null;

  /** This frame's surface, as main_loop asks for it (80011C50: g_updateMask 0x20000001 and the zone's flags); null without. */
  private surfaceDraws(): SurfaceDraw[] | null {
    const ram = this.player?.runtime.ram;
    if (!this.surface || !ram || !(ram.r32(G.updateMask) & 0x20000001)) return null;
    const { right, up } = this.axes();
    const crash = ram.r32(G.player);
    const wake = crash && ram.r32(crash + 0x100) >>> 28 === 10 ? this.player!.runtime.waves.wake() : null;
    const draws = this.surface.draws(ram.r32(0x80067a28 | 0), ram.r32(G.gameTimer) >>> 0, this.position, right, up, this.distance(), wake);
    return draws.length ? draws : null;
  }

  private drawSurface(draws: SurfaceDraw[], matrix: Float32Array): void {
    if (!draws.length) return;
    const gl = this.gl;
    if (!this.surfaceProgram) {
      const program = gl.createProgram()!;
      for (const [type, src] of [[gl.VERTEX_SHADER, SURFACE_VERTEX], [gl.FRAGMENT_SHADER, SURFACE_FRAGMENT]] as const) {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? "surface shader");
        gl.attachShader(program, sh);
      }
      gl.linkProgram(program);
      const vao = gl.createVertexArray()!, buffer = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      for (const i of [0, 1, 2]) gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(0, 3, gl.FLOAT, false, SURFACE_STRIDE, 0);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, SURFACE_STRIDE, 12);
      gl.vertexAttribPointer(2, 4, gl.UNSIGNED_SHORT, false, SURFACE_STRIDE, 16);
      this.surfaceProgram = { program, vao, buffer };
    }
    const { program, vao, buffer } = this.surfaceProgram;
    gl.useProgram(program);
    const at = (name: string) => gl.getUniformLocation(program, name);
    gl.uniformMatrix4fv(at("uMatrix"), false, matrix);
    gl.uniform1i(at("uPages"), 0);
    gl.uniform1i(at("uTextured"), Number(this.textured));
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pages);
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.disable(gl.CULL_FACE);
    for (const d of draws) {
      const layer = this.layers.get(d.tpag);
      if (layer === undefined) continue;
      gl.uniform1i(at("uLayer"), layer);
      gl.uniform1i(at("uPass"), d.pass === "opaque" ? -1 : d.pass === "darken" ? 4 : d.pass);
      gl.uniform1f(at("uNearer"), d.nearer);
      gl.bufferData(gl.ARRAY_BUFFER, d.data, gl.STREAM_DRAW);
      if (d.pass === "opaque") gl.disable(gl.BLEND);
      else {
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        const minus = d.pass === "darken" || d.pass === 2;
        gl.blendEquation(minus ? gl.FUNC_REVERSE_SUBTRACT : gl.FUNC_ADD);
        // the alpha is how much of the picture stays under the texel
        gl.blendFunc(gl.ONE, minus ? gl.ONE : gl.SRC_ALPHA);
      }
      gl.drawArrays(gl.TRIANGLES, 0, d.data.byteLength / SURFACE_STRIDE);
      gl.depthMask(true);
    }
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.useProgram(this.program);
  }

  /** The silhouettes in the shadows' textures (shadow.ts), from the models as this frame has them. */
  private drawShadows(ram: Ram, draws: ObjectDraw[]): void {
    const gl = this.gl;
    for (const { shadow, owner } of shadowPairs(ram)) {
      const d = draws.find((o) => o.obj === owner && !o.quads);
      if (!d) continue;
      // the whole model, whatever the owner's render mode cuts off (the record's mode is set back to the plain one)
      const mesh = this.objectGpu(d.clip ? { ...d, clip: null, key: d.key.replace(/:cut.*/, "") } : d);
      const drawn = mesh.primitives && drawShadow(ram, shadow, owner, mesh.primitives.points, d.matrix);
      const layer = drawn ? this.layers.get(drawn.at.tpag) : undefined;
      if (!drawn || layer === undefined || !this.pages) continue;
      const { x, y, width, height } = drawn.at;
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pages);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, x, y, layer, width, height, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, drawn.bytes);
    }
  }

  /** The object's mesh, built when it is not kept from an earlier frame. */
  private objectGpu(d: ObjectDraw): Gpu {
    let mesh = this.objectMeshes.get(d.key);
    if (mesh) this.objectMeshes.delete(d.key);
    else mesh = this.upload(objectMesh(d, this.layers));
    this.objectMeshes.set(d.key, mesh);
    return mesh;
  }

  /** The shader's settings for one object. */
  private setObject(d: ObjectDraw, reflections: boolean): void {
    const gl = this.gl;
    const u = this.uniforms;
    // the depth fade of draw kinds 8, 12 and 15 (objmesh.ts depthFade), by the depth of the object's place, as the
    // world's own fade goes by its vertices' (uRenderer 0x20)
    let flash = d.flash, more = 0;
    if (d.fade && this.effects) {
      const { forward } = this.axes();
      const past = Math.floor(forward.reduce((n, f, a) => n + f * (d.matrix[12 + a] - this.position[a]), 0)) - d.fade.start;
      if (past >= 0) {
        const own = Math.round(flash[3] * 4096);
        more = Math.min(past * 2 ** d.fade.shift, 4096);
        const color = d.fade.color ?? [flash[0], flash[1], flash[2]];
        flash = [color[0], color[1], color[2], Math.min(own + more, d.fade.most) / 4096];
      }
    }
    gl.uniform4f(u.uFlash, flash[0] / 255, flash[1] / 255, flash[2] / 255, flash[3]);
    gl.uniform1i(u.uFlip, Number(d.mirrored !== reflections));
    gl.uniform1ui(u.uTimer, (d.clock ?? this.timer) >>> 0);
    gl.uniform1i(u.uKind, d.light ? d.kind : d.kind === FAR_KIND && !d.quads ? FAR_KIND : 0);
    gl.uniform1i(u.uForce, d.quads ? 0 : forcedBlend(d.kind));
    gl.uniform4i(u.uSplit, d.water?.[0] ?? 0, d.water?.[1] ?? 0, d.water?.[2] ?? 0, d.water?.[3] ?? 0);
    if (d.water?.[0] === 2) gl.uniform3f(u.uSplitRow, ...((d.splitRow ?? [d.matrix[1], d.matrix[5], d.matrix[9]]) as [number, number, number]));
    if (d.light) {
      if (!this.specLoaded && this.player) {
        // the highlight table (8005C650, 128 bytes), from the executable in the runtime's memory
        const ram = this.player.runtime.ram;
        gl.uniform4iv(u.uSpec, Int32Array.from({ length: 128 }, (_, i) => ram.u8at((0x8005d268 + i) | 0)));
        this.specLoaded = true;
      }
      gl.uniform3i(u.uLightRow1, ...d.light.row1);
      gl.uniform3i(u.uLightRow3, ...d.light.row3);
      gl.uniform3i(u.uLightFar, ...d.light.far);
      gl.uniform1i(u.uLightAmount, more ? Math.min(((d.light.amount << 16) >> 16) + more, 4096) : d.light.amount);
    }
  }

  /** Projection, view and the object's own matrix. */
  private objectMatrix(d: ObjectDraw, view: Float32Array, reflections: boolean): Float32Array {
    // the reflection: y → H − y in model space
    const model = reflections ? d.mirrored3 ?? mul4(d.matrix, new Float32Array([1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, d.mirror!, 0, 1])) : d.matrix;
    if (!d.screen && !d.facing) return mul4(view, model);
    const camera = Float32Array.from(model);
    if (d.screen) {
      // screen space: camera-space already, z from the projection distance H (the GTE's TRZ, 800446F0)
      camera[14] += this.distance();
    } else {
      // sprites facing the screen (sprites.ts): the rotation is in camera axes already, the place a world position
      const { right, up, forward } = this.axes();
      const p = [0, 1, 2].map((a) => model[12 + a] - this.position[a]);
      const dot = (v: number[]) => v[0] * p[0] + v[1] * p[1] + v[2] * p[2];
      camera.set([dot(right), dot(up), dot(forward)], 12);
    }
    return mul4(this.projection(), camera);
  }

  private endObjects(): void {
    const gl = this.gl;
    const u = this.uniforms;
    while (this.objectMeshes.size > OBJECT_MESHES) {
      const [key, old] = this.objectMeshes.entries().next().value as [string, Gpu];
      this.release(old);
      this.objectMeshes.delete(key);
    }
    gl.uniform1i(u.uModel, 0);
    gl.uniform1ui(u.uTimer, this.timer >>> 0);
    gl.uniform1i(u.uFlip, 0);
    gl.uniform1i(u.uKind, 0);
    gl.uniform1i(u.uForce, 0);
    gl.uniform4i(u.uSplit, 0, 0, 0, 0);
  }

  private orderBuffer: WebGLBuffer | null = null;

  /**
   * The objects in the game's own order, for a level that draws no world (the title sequence): its pictures are flat
   * parts lying almost in one plane, put over each other by their ordering-table offsets (obj+0x118) alone, which a
   * depth buffer cannot follow. Each polygon goes in slot obj+0x118 + 1904 − its mean depth / 32, held to 0-2047
   * (8003EBE8-8003EC64; sprites 80044830; text by a formula of its own), and the slots are drawn from 0 up. A polygon
   * is linked in front of those already in its slot, so within a slot the first one added ends on top. The order they
   * are added in: the particle fields (before the objects update), text as each object updates, then the queue of
   * models and sprites from the last one queued to the first (gool_object_render links each in front: +0x2088;
   * object_draw_queue_flush 8003DB94 walks it), each one's polygons in its command list's order; and at the end of the
   * frame the fade and the pause's borders, in the last slot (`fade` draws them).
   */
  private drawOrdered(view: Float32Array, draws: ObjectDraw[], fields: ParticleField[], fade: () => void): void {
    const gl = this.gl;
    const u = this.uniforms;
    const added = [...draws.filter((d) => d.text), ...draws.filter((d) => !d.text).reverse()];
    const parts = added.map((d) => ({ d, mesh: this.objectGpu(d), matrix: this.objectMatrix(d, view, false) }));
    const h = this.distance();
    const items: { slot: number; part: number; k: number }[] = [];
    parts.forEach(({ d, mesh, matrix: m }, part) => {
      const list = mesh.primitives;
      if (!list) return;
      const base = slotBase(d, h);
      for (let k = 0; k < list.first.length; k++) {
        let sum = 0, behind = false;
        for (let o = 9 * k; o < 9 * k + 9; o += 3) {
          // the matrix's last row is the depth along the view
          const z = Math.floor(m[3] * list.points[o] + m[7] * list.points[o + 1] + m[11] * list.points[o + 2] + m[15] + 1e-3);
          if (z <= 0) behind = true;
          sum += z;
        }
        // the emitters drop a polygon with a vertex at or behind the camera (8003EBD0-8003EBE4)
        if (!behind) items.push({ slot: holdSlot(base - slotsOff(d, sum)), part, k });
      }
    });
    items.sort((a, b) => a.slot - b.slot || b.part - a.part || b.k - a.k);
    const indices: number[] = [];
    const runs: { part: number; slot: number; subtracts: boolean; from: number; count: number }[] = [];
    // a run ends where a field or the fade has to be drawn
    const cuts = [...fields.map((f) => f.slot), LAST_SLOT - 1];
    for (const { slot, part, k } of items) {
      const list = parts[part].mesh.primitives!;
      const subtracts = list.subtracts[k] !== 0;
      let run = runs[runs.length - 1];
      if (!run || run.part !== part || run.subtracts !== subtracts || cuts.some((c) => run.slot <= c && slot > c)) {
        run = { part, slot, subtracts, from: indices.length, count: 0 };
        runs.push(run);
      }
      run.slot = slot;
      for (let v = 0; v < list.count[k]; v++) indices.push(list.first[k] + v);
      run.count += list.count[k];
    }

    const waiting = [...fields].sort((a, b) => a.slot - b.slot);
    const drawFields = (before: number) => {
      while (waiting.length && waiting[0].slot < before) {
        this.drawField(waiting.shift()!, false);
        gl.useProgram(this.program);
      }
    };
    let faded = false;
    const drawUpTo = (slot: number) => {
      drawFields(slot);
      if (slot < LAST_SLOT || faded) return;
      faded = true;
      fade();
      gl.useProgram(this.program);
    };
    this.orderBuffer ??= gl.createBuffer()!;
    gl.bindVertexArray(null);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.orderBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, Uint32Array.from(indices), gl.STREAM_DRAW);
    gl.uniform1i(u.uModel, 1);
    for (const run of runs) {
      drawUpTo(run.slot);
      const { d, mesh, matrix } = parts[run.part];
      this.setObject(d, false);
      gl.disable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.bindVertexArray(mesh.vao);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.orderBuffer);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, mesh.table);
      gl.uniformMatrix4fv(u.uMatrix, false, matrix);
      gl.blendEquation(gl.FUNC_ADD);
      gl.blendFunc(gl.ONE, gl.SRC_ALPHA);
      gl.uniform1i(u.uMode, 3);
      gl.drawElements(gl.TRIANGLES, run.count, gl.UNSIGNED_INT, run.from * 4);
      if (run.subtracts) {
        gl.blendEquation(gl.FUNC_REVERSE_SUBTRACT);
        gl.blendFunc(gl.ONE, gl.ONE);
        gl.uniform1i(u.uMode, 2);
        gl.drawElements(gl.TRIANGLES, run.count, gl.UNSIGNED_INT, run.from * 4);
        gl.blendEquation(gl.FUNC_ADD);
      }
    }
    drawUpTo(Infinity);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    this.endObjects();
  }

  private fieldProgram: { program: WebGLProgram; depth: WebGLUniformLocation; vao: WebGLVertexArrayObject; buffer: WebGLBuffer } | null = null;

  /**
   * A particle field (effects.ts): lines one of the game's pixels wide, both ends included, coloured from end to end
   * (GPU LINE_G2, and 1×1 dots). With `tested` they go behind whatever is nearer than their ordering-table slot.
   */
  private drawField(field: ParticleField, tested: boolean): void {
    const count = field.lines.length / 6;
    if (!count) return;
    const gl = this.gl;
    if (!this.fieldProgram) {
      const shader = (type: number, src: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, shader(gl.VERTEX_SHADER, `#version 300 es
        layout(location = 0) in vec2 aPixel; layout(location = 1) in vec4 aColor; uniform float uDepth; uniform vec2 uOffset; out vec3 vColor;
        void main() {
          vColor = aColor.rgb;
          gl_Position = vec4(aPixel.x / 256.0 - 1.0, 1.0 - aPixel.y / ${DRAWN_HALF}.0, uDepth, 1.0);
          gl_Position.xy += uOffset;
        }`));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
        precision mediump float; in vec3 vColor; out vec4 color;
        void main() { color = vec4(vColor, 1.0); }`));
      gl.linkProgram(program);
      const vao = gl.createVertexArray()!, buffer = gl.createBuffer()!;
      gl.bindVertexArray(vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 8);
      this.fieldProgram = { program, depth: gl.getUniformLocation(program, "uDepth")!, vao, buffer };
    }
    const data = new DataView(new ArrayBuffer(count * 6 * 12));
    let o = 0;
    const put = (x: number, y: number, c: number) => {
      data.setFloat32(o, x, true);
      data.setFloat32(o + 4, y, true);
      data.setUint32(o + 8, c, true);
      o += 12;
    };
    for (let i = 0; i < count; i++) {
      let [x0, y0, c0, x1, y1, c1] = field.lines.subarray(6 * i, 6 * i + 6);
      const flat = Math.abs(x1 - x0) >= Math.abs(y1 - y0);
      if (flat ? x1 < x0 : y1 < y0) [x0, y0, c0, x1, y1, c1] = [x1, y1, c1, x0, y0, c0];
      // the strip of pixels along the longer way, one pixel across it
      const quad = flat
        ? [[x0, y0, c0], [x0, y0 + 1, c0], [x1 + 1, y1, c1], [x1 + 1, y1 + 1, c1]]
        : [[x0, y0, c0], [x0 + 1, y0, c0], [x1, y1 + 1, c1], [x1 + 1, y1 + 1, c1]];
      for (const k of [0, 1, 2, 1, 3, 2]) put(quad[k][0], quad[k][1], quad[k][2]);
    }
    const f = slotDepth(field.slot);
    gl.useProgram(this.fieldProgram.program);
    gl.uniform1f(this.fieldProgram.depth, (FAR + NEAR) / (FAR - NEAR) + (-2 * FAR * NEAR) / (FAR - NEAR) / f);
    gl.uniform2f(gl.getUniformLocation(this.fieldProgram.program, "uOffset"), ...this.offset());
    gl.bindVertexArray(this.fieldProgram.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.fieldProgram.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW);
    if (tested) gl.enable(gl.DEPTH_TEST);
    else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(false);
    if (field.blend === null) gl.disable(gl.BLEND);
    else {
      gl.enable(gl.BLEND);
      gl.blendColor(0, 0, 0, field.blend === 0 ? 0.5 : 0.25);
      gl.blendEquation(field.blend === 2 ? gl.FUNC_REVERSE_SUBTRACT : gl.FUNC_ADD);
      if (field.blend === 0) gl.blendFunc(gl.CONSTANT_ALPHA, gl.CONSTANT_ALPHA);
      else if (field.blend === 3) gl.blendFunc(gl.CONSTANT_ALPHA, gl.ONE);
      else gl.blendFunc(gl.ONE, gl.ONE);
    }
    gl.drawArrays(gl.TRIANGLES, 0, count * 6);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  private render(): void {
    const gl = this.gl;
    const c = this.canvas;
    const width = Math.max(1, Math.round(c.clientWidth * devicePixelRatio));
    const height = Math.max(1, Math.round(c.clientHeight * devicePixelRatio));
    if (c.width !== width || c.height !== height) {
      c.width = width;
      c.height = height;
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 1);
    gl.depthMask(true);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const shape = (3 / 4) * (DRAWN_HALF / SCREEN_HALF);
    const w = Math.min(width, Math.round(height / shape));
    const h = Math.min(height, Math.round(width * shape));
    const [x0, y0] = [Math.floor((width - w) / 2), Math.floor((height - h) / 2)];
    gl.viewport(x0, y0, w, h);
    gl.enable(gl.SCISSOR_TEST);
    // the game camera's background: one colour, or two split at a line that moves with the pitch (frame_end)
    const game = this.cameraMode === "game" && this.camera;
    const drawn = game && this.player ? this.player.picture : { shift: 0, cover: 0, filled: true, fillsNext: true };
    const bg = game && drawn.filled ? this.camera!.background(drawn.cover, this.distance()) : { top: [0, 0, 0], bottom: [0, 0, 0], split: 216 };
    const line = Math.round((bg.split / 216) * h);
    for (const [rgb, from, to] of [[bg.top, h - line, h], [bg.bottom, 0, h - line]] as const) {
      if (to <= from) continue;
      gl.scissor(x0, y0 + from, w, to - from);
      gl.clearColor(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.scissor(x0, y0, w, h);
    // the picture streams' draws into the texture pages (opcode 0x4D: the warp room's save slot pictures)
    if (this.player && this.pages) {
      for (const eid of this.player.changedPages()) {
        const layer = this.layers.get(eid);
        const page = this.player.runtime.nsf.textures.get(eid);
        if (layer === undefined || !page) continue;
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pages);
        gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, 512, 128, 1, gl.RED_INTEGER, gl.UNSIGNED_BYTE, page.subarray(0, 0x10000));
      }
    }
    // no background fill (frame_end 80016598): this frame goes over what the draw buffer held, the picture of two
    // frames before
    if (!drawn.filled) this.drawKept();
    // frame_end's copy of the full-screen picture (FUN_8002706C) goes under everything the frame then draws
    const picture = game ? this.player?.screenPicture : null;
    if (picture) this.drawScreenPicture(picture);
    if (!this.worlds.size && !this.player) return;
    gl.useProgram(this.program);
    const u = this.uniforms;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.pages);
    gl.uniform1i(u.uPages, 0);
    gl.uniform1i(u.uTable, 1);
    gl.uniform1i(u.uTextured, Number(this.textured));
    gl.uniform1ui(u.uTimer, this.timer >>> 0);
    gl.uniform1iv(u.uLodShift, LOD_SHIFTS);
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    // the game camera draws the current zone's worlds (sky first, as the zones list them), and none while g_updateMask
    // lacks bit 1 (main_loop 80011B70); the others every world
    const zone = game ? this.camera!.zone : null;
    const shown = game && this.player && !this.player.drawsWorld ? []
      : zone ? zone.worlds.map((eid) => this.worlds.get(eid)).filter((w) => !!w) : [...this.worlds.values()];
    // the game camera draws only the polygons in the list of its place on the path (world_render 80041E5C): those
    // behind it or too near it are not listed, and would stand in its way
    const place = zone ? this.camera!.drawList() : null;
    const list = place && this.lists?.at(place.eid, place.point);
    const listed = !!list;
    this.setRenderer();
    if (list) zone!.worlds.forEach((eid, i) => {
      const w = this.worlds.get(eid);
      if (w) this.keepListed(w, list, i);
      if (!w || w.sky) return;
      this.keepListed(w, list, i, "covered");
      this.keepListed(w, this.lists!.under(place.eid, place.point), i, "under");
      this.keepListed(w, this.lists!.under(place.eid, place.point, true), i, "halves");
    });
    const skies = shown.filter((w) => w.sky);
    // skies have no zone offset: the 0x800004 renderer measures their vertices as they are (zone_worlds_resolve)
    gl.uniform3i(u.uDarkCam, 0, 0, 0);
    // and the wave adds the camera's x + z (scratch 192 + 200) to their camera-relative vertices
    const cam8 = this.player ? [0, 2].map((a) => this.player!.runtime.ram.r32((0x80065cf0 + 4 * a) | 0) >> 8) : [0, 0];
    gl.uniform1i(u.uWaveCam, cam8[0] + cam8[1]);
    // the sky lies behind everything, however near its dome is: it and what goes under the list's gaps get depths of
    // their own behind the world's, so neither can hide any of it
    gl.depthRange(0.75, 1);
    for (const sky of skies) this.draw(sky, this.matrix([0, 0, 0]), listed);
    gl.uniform1i(u.uWaveCam, 0);
    // the stars, rain, snow and dots (effects.ts), for the game camera: those in the last slots go behind the world,
    // and behind the sky's polygons but for the farthest
    const fields = game && this.effects ? (this.player?.fields ?? []) : [];
    const surface = this.surfaceDraws();
    const ordered = !!game && !!this.player && !this.player.drawsWorld && !surface;
    for (const f of fields) if (!ordered && f.slot <= 1) this.drawField(f, true);
    gl.useProgram(this.program);
    const ram = this.player?.runtime.ram;
    if (ram) gl.uniform3i(u.uDarkCam, ...([0, 1, 2].map((a) => ram.r32((0x80065cf0 + 4 * a) | 0) >> 10) as [number, number, number]));
    const matrix = this.matrix(this.position);
    const draws = this.objectsShown ? (this.player?.draws() ?? []) : [];
    const under = (beyond: number, part: "solid" | "blended") => {
      gl.uniform1f(u.uBeyond, beyond);
      for (const world of shown) if (!world.sky) this.draw(world, matrix, beyond ? "halves" : "under", part);
      gl.uniform1f(u.uBeyond, 0);
    };
    // what the list leaves out for the game's smaller picture (slst.ts `under`), under everything listed: only its gaps
    // show it. The quads' other halves once more by depth if they are far away, for gaps in front of something listed;
    // not if near, where the game leaves out what would stand in the camera's way. The rest never by depth: it can be
    // the other version of listed ground, in the same place (the far path of 0B flickered between the two)
    if (listed) {
      gl.depthRange(0.5, 0.75);
      under(0, "solid");
      gl.depthRange(0, 0.5);
      under(FAR_GAPS, "solid");
    }
    gl.depthRange(0, 0.5);
    // render mode 12's reflections go in deeper depth slots than the floor (248(v1)): drawn before the world, the
    // floor's solid texels hide them and its see-through ones blend over them
    if (this.player) this.drawShadows(this.player.runtime.ram, draws);
    if (!ordered) this.drawObjects(matrix, draws, "reflections");
    // everything solid first, then what shows through, as the game's far-to-near order comes out: a portal's rings
    // blend over the solid disc behind them, water over what is under it
    for (const world of shown) if (!world.sky) this.draw(world, matrix, listed, "solid");
    // of two polygons in one place the one later in the list shows (80041550); the other goes a little behind it
    const covered = (part: "solid" | "blended") => {
      if (!listed) return;
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(1, 16);
      for (const world of shown) if (!world.sky && world.covered!.groups.some(([, n]) => n)) this.draw(world, matrix, "covered", part);
      gl.disable(gl.POLYGON_OFFSET_FILL);
    };
    covered("solid");
    if (surface) this.drawSurface(surface.filter((d) => d.pass === "opaque"), matrix);
    const ground = this.effects ? this.player?.ground : null;
    if (ground) this.drawGround(ground, matrix, shown, list ?? null, zone?.worlds ?? []);
    let crash = false;
    if (!ordered) crash = this.drawObjects(matrix, draws, "solid");
    covered("blended");
    for (const world of shown) if (!world.sky) this.draw(world, matrix, listed, "blended");
    if (listed) under(FAR_GAPS, "blended");
    if (surface) this.drawSurface(surface.filter((d) => d.pass !== "opaque"), matrix);
    const end = () => this.drawFrameEnd(drawn.cover, x0, y0, w, h);
    if (ordered) this.drawOrdered(matrix, draws, fields, end);
    else {
      this.drawObjects(matrix, draws, "blended");
      this.drawObjects(matrix, draws, "screen");
      for (const f of fields) if (f.slot > 1) this.drawField(f, true);
      gl.useProgram(this.program);
    }
    // the stand-in marks where Crash is when nothing else does: no scripts running, or objects switched off (when the
    // scripts run and draw nothing for him, as in the title level, the game shows nothing either)
    if (this.camera && this.cameraMode !== "free" && this.marker && !crash && (!this.player || !this.objectsShown)) {
      gl.uniform1i(u.uTextured, 0);
      gl.uniform1i(u.uRenderer, 0);
      this.draw(this.marker, this.matrix(this.position.map((v, i) => v - this.target[i] / 256)));
    }
    if (!ordered) {
      end();
      gl.useProgram(this.program);
      gl.enable(gl.DEPTH_TEST);
      this.drawObjects(matrix, draws, "last");
    }
    if (game && this.player && (this.player.paused || !drawn.filled || !drawn.fillsNext)) this.keepPicture(x0, y0, w, h);
  }

  /**
   * What frame_end adds to the last slot, over the picture in the viewport given: the pause's black borders (`cover`,
   * FUN_80016C58), then the fade. Drawn before what the objects put there (LAST_SLOT).
   */
  private drawFrameEnd(cover: number, x0: number, y0: number, w: number, h: number): void {
    const gl = this.gl;
    if (cover) {
      // FUN_80016C58's black rectangles around the shrunk picture: in pixels of 512 x 240, of which the picture's 216
      // lines start at 12
      const n = cover;
      const px = (v: number) => Math.round((v / 512) * w), py = (v: number) => Math.round((Math.max(0, 228 - v) / 216) * h);
      gl.clearColor(0, 0, 0, 1);
      for (const [left, right, top] of [[512 - 25 * n, 512, 0], [0, 512, 240 - 15 * n], [0, (9 * n) >> 3, 0]]) {
        gl.scissor(x0 + px(left), y0, px(right) - px(left), Math.min(h, py(top)));
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
      gl.scissor(x0, y0, w, h);
    }
    if (this.player) this.drawFade(this.player.fade);
  }

  /** Counts the game frames run, to tell a frame drawn again from a new one. */
  private gameFrame = 0;
  /** The last pictures drawn, for frames without a background fill (the game's two draw buffers keep theirs). */
  private kept: { frame: number; texture: WebGLTexture }[] = [];

  private keepPicture(x: number, y: number, w: number, h: number): void {
    const gl = this.gl;
    let slot = this.kept.find((k) => k.frame === this.gameFrame);
    if (!slot) {
      if (this.kept.length < 3) this.kept.push((slot = { frame: 0, texture: this.texture(gl.TEXTURE_2D) }));
      else slot = this.kept.reduce((a, b) => (a.frame < b.frame ? a : b));
      slot.frame = this.gameFrame;
    }
    gl.activeTexture(gl.TEXTURE3);
    gl.bindTexture(gl.TEXTURE_2D, slot.texture);
    gl.copyTexImage2D(gl.TEXTURE_2D, 0, gl.RGB, x, y, w, h, 0);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
  }

  /** The picture of two game frames ago, else the last one's; black without one. */
  private drawKept(): void {
    const from = [2, 1].map((n) => this.kept.find((k) => k.frame === this.gameFrame - n)).find((k) => k);
    if (!from) return;
    this.gl.activeTexture(this.gl.TEXTURE0);
    this.gl.bindTexture(this.gl.TEXTURE_2D, from.texture);
    this.drawFullPicture(true);
  }

  /** The zone's world renderer and its settings for this frame (Crash 3 80021E94); the default one without a camera. */
  private setRenderer(): void {
    const gl = this.gl;
    const u = this.uniforms;
    const r = this.camera?.renderSettings();
    const ram = this.player?.runtime.ram;
    // the raised ground's handlers take the place of whatever the zone asked for; its flat polygons are the default's
    const renderer = r && this.effects && !this.player?.ground ? r.renderer : 0;
    gl.uniform1i(u.uRenderer, renderer);
    gl.uniform1i(u.uLodStep, r?.lodStep ?? 6);
    if (!r) return;
    // 0x40's setup (80041E58): the pulse from the game timer world_render gets (scratch 28): (timer << 7) & 0xFFF,
    // folded back past 2048
    const t = ((ram ? ram.r32(0x80069034 | 0) : this.timer) << 7) & 0xfff;
    gl.uniform1i(u.uPulse, t > 2048 ? 4096 - t : t);
    gl.uniform2i(u.uWaterArgs, r.water[0], r.water[1]);
    if (!this.waveSines) this.waveSines = this.camera!.waveSines();
    gl.uniform1iv(u.uWaterSin, this.waveSines);
    gl.uniform1ui(u.uWaterColor, (this.player?.renderGlobals[0] ?? 0) & 0xffffff);
    // the far colour: 80043004 splits 80067A10 (0x282C300 under this flag): RFC from bits 20-27, GFC 12-19, BFC 4-11;
    // the setups of 0x40 and 0x800004 make it black
    const far = renderer === 0x8000000 ? 0x282c300 : 0;
    gl.uniform3i(u.uFarColor, (far >>> 20) & 0xff, (far >>> 12) & 0xff, (far >>> 4) & 0xff);
    if (ram) {
      const quarter = (o: number) => {
        const v = ram.r32((0x80067700 + o) | 0);
        return ((v >> 18) << 16) | (((v << 16) >> 18) & 0xffff);
      };
      const z = (o: number) => ram.r32((0x80067700 + o) | 0) >> 2;
      gl.uniform4i(u.uDarkLights, quarter(0), z(4), quarter(8), z(12));
    }
  }
  private waveSines: number[] | null = null;

  private pictureProgram: WebGLProgram | null = null;
  private pictureTexture: WebGLTexture | null = null;
  private pictureVersion = -1;
  private pictureWidth = 0;

  /**
   * FUN_8002706C: VRAM x 0, y 264, `width` halfwords by 240 rows (MoveImage into the draw buffer), drawn over the
   * whole screen with no depth. The picture is turned into colours again only when the stream wrote VRAM since.
   */
  private drawScreenPicture(picture: { vram: Uint16Array; width: number; version: number }): void {
    const gl = this.gl;
    const width = Math.min(1024, picture.width);
    if (!width) return;
    this.pictureTexture ??= gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.pictureTexture);
    if (picture.version !== this.pictureVersion || width !== this.pictureWidth) {
      const rgba = new Uint8Array(width * 240 * 4);
      for (let y = 0; y < 240; y++) {
        for (let x = 0; x < width; x++) {
          const c = picture.vram[(264 + y) * 1024 + x], o = (y * width + x) * 4;
          rgba[o] = (c & 31) << 3;
          rgba[o + 1] = ((c >> 5) & 31) << 3;
          rgba[o + 2] = ((c >> 10) & 31) << 3;
          rgba[o + 3] = 255;
        }
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, 240, 0, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      this.pictureVersion = picture.version;
      this.pictureWidth = width;
    }
    this.drawFullPicture(false);
  }

  /** The texture on unit 0 over the whole picture, with no depth; `up`: its first row is the bottom one. */
  private drawFullPicture(up: boolean): void {
    const gl = this.gl;
    if (!this.pictureProgram) {
      const shader = (type: number, src: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, shader(gl.VERTEX_SHADER, `#version 300 es
        out vec2 vUv; uniform int uUp;
        void main() {
          vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2.0;
          vUv = vec2(p.x, uUp == 1 ? p.y : 1.0 - p.y);
          gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
        }`));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
        precision mediump float; uniform sampler2D uPicture; in vec2 vUv; out vec4 color;
        void main() { color = vec4(texture(uPicture, vUv).rgb, 1.0); }`));
      gl.linkProgram(program);
      this.pictureProgram = program;
    }
    gl.useProgram(this.pictureProgram);
    gl.uniform1i(gl.getUniformLocation(this.pictureProgram, "uUp"), Number(up));
    gl.uniform1i(gl.getUniformLocation(this.pictureProgram, "uPicture"), 0);
    gl.disable(gl.DEPTH_TEST);
    gl.disable(gl.BLEND);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private fadeProgram: { program: WebGLProgram; shade: WebGLUniformLocation } | null = null;

  /**
   * frame_end's fade (FUN_80016B08): a full-screen rectangle of grey `shade`, subtracted from the picture (blend mode
   * 2), or added (mode 1) when g_updateMask has 0x800000.
   */
  private drawFade(fade: { shade: number; adds: boolean }): void {
    if (!fade.shade) return;
    const gl = this.gl;
    if (!this.fadeProgram) {
      const shader = (type: number, src: string) => {
        const sh = gl.createShader(type)!;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        return sh;
      };
      const program = gl.createProgram()!;
      gl.attachShader(program, shader(gl.VERTEX_SHADER, `#version 300 es
        void main() { gl_Position = vec4(float(gl_VertexID & 1) * 4.0 - 1.0, float(gl_VertexID >> 1) * 4.0 - 1.0, 0.0, 1.0); }`));
      gl.attachShader(program, shader(gl.FRAGMENT_SHADER, `#version 300 es
        precision mediump float; uniform float uShade; out vec4 color;
        void main() { color = vec4(vec3(uShade), 1.0); }`));
      gl.linkProgram(program);
      this.fadeProgram = { program, shade: gl.getUniformLocation(program, "uShade")! };
    }
    gl.useProgram(this.fadeProgram.program);
    gl.uniform1f(this.fadeProgram.shade, fade.shade / 255);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquation(fade.adds ? gl.FUNC_ADD : gl.FUNC_REVERSE_SUBTRACT);
    gl.bindVertexArray(null);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.blendEquation(gl.FUNC_ADD);
    gl.disable(gl.BLEND);
  }
}

/** Column-major 4x4 product a · b. */
function mul4(a: Float32Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    for (let row = 0; row < 4; row++) {
      let v = 0;
      for (let k = 0; k < 4; k++) v += a[k * 4 + row] * b[col * 4 + k];
      out[col * 4 + row] = v;
    }
  }
  return out;
}

/** A white box, 100 units on a side, standing on its base: the stand-in for Crash, drawn untextured. */
function markerMesh(): WorldMesh {
  const corners = [-50, 50];
  const faces = [
    [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]], [[0, 0, 1], [0, 1, 1], [1, 1, 1], [1, 0, 1]],
    [[0, 0, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1]], [[1, 0, 0], [1, 0, 1], [1, 1, 1], [1, 1, 0]],
    [[0, 0, 0], [0, 0, 1], [1, 0, 1], [1, 0, 0]], [[0, 1, 0], [1, 1, 0], [1, 1, 1], [0, 1, 1]],
  ];
  const data = new ArrayBuffer(36 * WORLD_STRIDE);
  const dv = new DataView(data);
  let o = 0;
  faces.forEach((face, f) => {
    const shade = 150 + f * 15;
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const [x, y, z] = face[k];
      dv.setFloat32(o, corners[x], true);
      dv.setFloat32(o + 4, y * 100, true);
      dv.setFloat32(o + 8, corners[z], true);
      for (let c = 0; c < 3; c++) dv.setUint8(o + 12 + c, shade);
      dv.setUint8(o + 15, 255);
      o += WORLD_STRIDE; // depth point and texture word stay 0: untextured
    }
  });
  return { data, groups: [[0, 0], [0, 0], [0, 0], [0, 36], [0, 0]], table: new Uint32Array(1024), polygons: 12, skipped: 0, missingPages: 0 };
}
