// The developer in the tray. Looks through the moving surface at the print below.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform sampler2D uWaves;     // height in r
uniform vec2 uWaveSize;       // texels
uniform vec4 uTray;           // centre xz, inner half size
uniform float uCorner;
uniform float uDepth;
uniform vec4 uPrint;          // centre xz, half size of the sheet
uniform float uPrintY;        // height of the sheet above the bottom
uniform float uPrintIn;       // 0 = no print in the tray
uniform float uBorder;
uniform sampler2D uBefore;
uniform sampler2D uAfter;
uniform sampler2D uTiles;     // how far each tile has developed
uniform vec2 uGrid;
uniform float uSlosh;
out vec4 color;

float box(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

float ripple(vec2 uv) {
  float tiny = texture(uNoise, vWorld.xz * 0.11 + uTime * vec2(0.010, 0.006)).r + texture(uNoise, vWorld.xz * 0.17 - uTime * vec2(0.007, 0.012)).g;
  return texture(uWaves, uv).r + tiny * 0.010 * uSlosh;
}

// What looks developed is what the engine has really finished: the edge runs along the border of the
// finished tiles, and its soft waves reach as far into them as out of them.
float developed(vec2 uv, out float front) {
  vec2 g = uv * uGrid, cell = min(floor(g), uGrid - 1.0);
  float wobble = texture(uNoise, uv * 1.3).r * 0.6 + texture(uNoise, uv * 5.0).g * 0.4 - 0.5;
  // Distance to the nearest tile that is settled, not settled, started and not started.
  float settled = 1.0, unsettled = 1.0, started = 1.0, waiting = 1.0, spread = 0.0, glow = 0.0;
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      vec2 k = cell + vec2(x, y);
      if (k.x < 0.0 || k.y < 0.0 || k.x >= uGrid.x || k.y >= uGrid.y) continue;
      float t = texelFetch(uTiles, ivec2(k), 0).r;
      vec2 d = abs(g - k - 0.5);
      float away = length(max(d - 0.5, 0.0));
      if (t >= 1.0) settled = min(settled, away); else unsettled = min(unsettled, away);
      if (t > 0.0) started = min(started, away); else waiting = min(waiting, away);
      if (t <= 0.0 || t >= 1.0) continue;
      // A new tile spreads from its middle.
      float far = mix(length(d), max(d.x, d.y), 0.55) + wobble * 0.3;
      float a = 1.0 - smoothstep(t * 1.3 - 0.3, t * 1.3, far);
      spread = max(spread, a);
      glow = max(glow, (1.0 - abs(a * 2.0 - 1.0)) * (1.0 - smoothstep(0.75, 1.0, t)));
    }
  float before = smoothstep(-0.09, 0.09, unsettled - settled + wobble * 0.3);
  float now = smoothstep(-0.09, 0.09, waiting - started + wobble * 0.3);
  front = glow * now;
  return max(before, now * spread);
}

void main() {
  vec2 local = vWorld.xz - uTray.xy;
  if (box(local, uTray.zw, uCorner) > 0.0) discard;
  vec2 uv = local / (2.0 * uTray.zw) + 0.5;
  vec2 e = 2.0 / uWaveSize;   // a wide stencil keeps the refraction smooth
  float hx = ripple(uv + vec2(e.x, 0.0)) - ripple(uv - vec2(e.x, 0.0));
  float hz = ripple(uv + vec2(0.0, e.y)) - ripple(uv - vec2(0.0, e.y));
  vec3 n = normalize(vec3(-hx * 3.1, 1.0, -hz * 3.1));
  vec3 v = normalize(uEye - vWorld);
  vec3 into = refract(-v, n, 0.75);

  // Bottom of the enamel tray with moulded ribs.
  vec2 floorAt = local + into.xz / -into.y * uDepth;
  float wall = box(floorAt, uTray.zw, uCorner);
  float rib = abs(fract(floorAt.x * 1.25) - 0.5) * 2.0;
  float ribEdge = smoothstep(0.62, 0.78, rib) * smoothstep(0.0, -0.25, wall);
  vec3 enamel = lin(vec3(0.90, 0.885, 0.85)) * (0.80 + 0.12 * ribEdge) * mix(0.55, 1.0, smoothstep(0.12, -0.45, wall));
  vec3 light = safelight(vec3(floorAt.x + uTray.x, 0.0, floorAt.y + uTray.y), vec3(0.0, 1.0, 0.0));
  vec3 c = enamel * adapted(light, 0.35) * 1.05;

  // The sheet floats between the bottom and the surface.
  float printDepth = max(uDepth - uPrintY, 0.01);
  vec2 at = local + into.xz / -into.y * printDepth - (uPrint.xy - uTray.xy);
  vec2 shadowAt = floorAt - (uPrint.xy - uTray.xy) - vec2(0.03, 0.06);
  c *= 1.0 - 0.45 * uPrintIn * (1.0 - smoothstep(-0.08, 0.10, box(shadowAt, uPrint.zw, 0.02)));
  float front = 0.0;
  float px = fwidth(vWorld.x) * 0.75 + 0.0005;
  float onSheet = 1.0 - smoothstep(-px, px, box(at, uPrint.zw, 0.01));
  if (onSheet > 0.0) {
    vec2 inner = uPrint.zw - uBorder;
    vec3 paper = vec3(0.953, 0.933, 0.890);
    vec3 base = lin(paper);
    vec2 p = at / (2.0 * inner) + 0.5;
    float onImage = 1.0 - smoothstep(-px, px, box(at, inner, 0.0));
    if (onImage > 0.0) {
      p = clamp(p, 0.0, 1.0);
      float a = developed(p, front);
      vec4 before = texture(uBefore, p), after = texture(uAfter, p);
      // Not yet processed: only a pale trace of the original on the paper.
      vec3 trace = mix(paper, before.rgb + paper * (1.0 - before.a), 0.26);
      vec3 done = after.rgb + paper * (1.0 - after.a);
      base = mix(base, lin(mix(trace, done, a)) * (1.0 - 0.35 * front), onImage);
    }
    c = mix(c, base * adapted(light, 0.70) * 1.55, uPrintIn * onSheet);
  }
  // Light focused by the waves, and the warm colour of the liquid.
  float bend = ripple(uv + e * vec2(1.5, 0.0)) + ripple(uv - e * vec2(1.5, 0.0)) + ripple(uv + e * vec2(0.0, 1.5)) + ripple(uv - e * vec2(0.0, 1.5)) - 4.0 * ripple(uv);
  c *= clamp(1.0 - bend * 2.6, 0.75, 1.5);
  c *= vec3(0.97, 0.90, 0.84);
  c += front * AMBER * 0.16;

  // The lamp mirrored in the surface breaks up in the ripples.
  vec3 r = reflect(-v, n);
  float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 lamp = uLamps[1].xyz - vWorld;
  float along = max(dot(lamp, r), 0.0);
  float miss = length(lamp - r * along);
  c += (AMBER * 13.0 * (1.0 - smoothstep(0.05, 0.85, miss)) + RED * 1.6 * (1.0 - smoothstep(0.2, 3.2, miss))) * fresnel * (1.0 - uDay);
  c += uDay * vec3(0.9) * fresnel;
  c *= 1.0 - 0.30 * smoothstep(-0.06, 0.0, box(local, uTray.zw, uCorner));
  color = finish(c, 0.8);
}
