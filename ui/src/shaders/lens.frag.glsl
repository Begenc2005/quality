// Looking up into the enlarger: barrel, iris blades and, behind them, the live camera.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform float uOpen;         // 0 = blades shut, 1 = open
uniform vec2 uGate;          // half size of the film gate; the barrel is 1 unit wide
uniform float uLive;         // 1 = picture comes from uVideo, 2 = the native preview is behind the page
uniform sampler2D uVideo;
uniform vec4 uCrop;          // offset and scale of the video
uniform sampler2D uEngraving;
uniform float uFlash;
out vec4 color;
const float TAU = 6.2831853;
const float BLADES = 9.0;

void main() {
  vec2 p = (vUv - 0.5) * 12.0;   // seen from below, +y is up on the screen
  float r = length(p), angle = atan(p.y, p.x);
  vec3 c = vec3(0.0);
  float glass = 0.0;
  if (r < 1.0) {
    // The opening is a polygon. Each blade lies on the next one all the way round.
    float a = mix(-0.02, 1.05, uOpen);
    float turn = uOpen * 1.1;
    float best = -1.0, edge = 1.0, along = 0.0, over = 1.0;
    for (float k = 0.0; k < BLADES; k++) {
      float t = turn + k * TAU / BLADES, u = t + TAU / BLADES;
      vec2 nk = vec2(cos(t), sin(t)), nn = vec2(cos(u), sin(u));
      float s = dot(p, nk) - a, s2 = dot(p, nn) - a;
      if (s > 0.0 && s2 <= 0.0) { best = k; edge = s; over = -s2; along = dot(p, vec2(-nk.y, nk.x)); }
    }
    if (best >= 0.0) {
      vec3 metal = mix(vec3(0.030, 0.026, 0.025), vec3(0.085, 0.072, 0.066), 0.5 + 0.5 * sin(best * 2.4 + along * 2.0));
      metal *= 0.75 + 0.5 * texture(uNoise, vec2(along * 0.12, edge * 1.6) + best * 0.37).r;
      float glint = pow(0.5 + 0.5 * cos(angle - 1.9 + best * 0.12), 6.0);
      c = metal * (RED * 0.8 + AMBER * 1.0 * glint + 0.12);
      c += AMBER * 0.35 * smoothstep(0.012, 0.0, edge) * (0.4 + glint);
      c *= 0.35 + 0.65 * smoothstep(0.0, 0.10, over);
    } else {
      vec2 g = abs(p) - uGate;
      float gate = max(g.x, g.y);
      if (gate < 0.0) {
        glass = 1.0;
        if (uLive > 0.5 && uLive < 1.5) c = lin(texture(uVideo, (p / uGate * 0.5 + 0.5) * uCrop.zw + uCrop.xy).rgb);
        // Reflections of the safelight on the front glass.
        float bow = smoothstep(0.05, 0.0, abs(length(p - vec2(-0.16, 0.30)) - 0.80)) * smoothstep(0.1, 0.9, p.y);
        c += (RED * 0.10 + AMBER * 0.03) * bow;
      } else {
        c = vec3(0.004) + RED * 0.03 * smoothstep(0.012, 0.0, gate);
      }
    }
    c *= mix(1.0, smoothstep(1.0, 0.93, r), 1.0 - glass);
  } else {
    float slope = smoothstep(1.0, 1.10, r) * (1.0 - smoothstep(1.28, 1.31, r));
    float ring = fract((r - 1.0) * 22.0);
    vec2 dir = p / r;
    float lit = pow(max(dot(dir, normalize(vec2(-0.45, 0.9))), 0.0), 2.0) + 0.55 * pow(max(dot(dir, normalize(vec2(0.6, -0.8))), 0.0), 4.0);
    vec3 metal = vec3(0.045, 0.038, 0.036) * (0.7 + 0.3 * smoothstep(0.1, 0.3, ring) * (1.0 - slope));
    c = metal * (RED * 1.6 * lit + AMBER * 1.5 * lit * lit + RED * 0.22);
    float lip = smoothstep(0.012, 0.0, abs(r - 1.012)) + 0.7 * smoothstep(0.010, 0.0, abs(r - 1.30));
    c += lip * (AMBER * 0.55 * lit + RED * 0.18);
    vec4 cut = texture(uEngraving, vec2(p.x, -p.y) / 2.8 + 0.5);
    c = mix(c, lin(vec3(1.0, 0.72, 0.46)) * (0.35 + 0.9 * lit), cut.a * slope);
    // The housing falls away into the dark.
    float out1 = smoothstep(1.31, 2.4, r);
    vec3 board = vec3(0.028, 0.018, 0.016) * (RED * 2.2 * (0.35 + lit) + AMBER * 0.6 * lit);
    c = mix(c, board * (1.0 - 0.75 * out1), step(1.31, r));
  }
  c += uFlash * vec3(1.0, 0.93, 0.8);
  color = finish(c, glass > 0.5 ? 0.0 : 1.0);
  if (glass > 0.5 && uLive > 1.5) color.a = uFlash;   // a real hole: the native preview shows through
}
