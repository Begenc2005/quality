uniform vec3 uEye;
uniform float uDay;      // 0 = safelight, 1 = daylight
uniform float uTime;
uniform vec2 uView;
uniform vec4 uLamps[4];  // place and strength of the red lamps
uniform sampler2D uNoise;
uniform float uFine;     // 0 on slow graphics: skips the finest details

const vec3 RED = vec3(0.76, 0.038, 0.0137);
const vec3 AMBER = vec3(1.0, 0.323, 0.045);

vec3 lin(vec3 c) { return pow(max(c, 0.0), vec3(2.2)); }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// The light of the safelights: amber where it is strong, red where it fades.
vec3 safelight(vec3 p, vec3 n) {
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 l = uLamps[i].xyz - p;
    float d = length(l);
    float a = uLamps[i].w * max(dot(n, l / d) * 0.85 + 0.15, 0.0) / (1.0 + pow(d / 4.9, 5.0));
    sum += a * mix(RED, AMBER, smoothstep(0.35, 1.25, a));
  }
  return sum;
}
// Eyes adapt to the red light and see pale things as pale; without this, paper would look painted red.
vec3 adapted(vec3 red, float amount) { return mix(red, luma(red) * vec3(2.35, 1.42, 0.98), amount); }
vec3 shine(vec3 p, vec3 n, float power) {
  vec3 v = normalize(uEye - p), sum = vec3(0.0);
  for (int i = 0; i < 4; i++) {
    vec3 l = uLamps[i].xyz - p;
    float d = length(l);
    sum += uLamps[i].w * pow(max(dot(n, normalize(l / d + v)), 0.0), power) / (1.0 + pow(d / 4.9, 5.0)) * mix(RED, AMBER, 0.55);
  }
  vec3 sun = normalize(vec3(-0.45, 0.8, -0.4));
  return sum * (1.0 - uDay) + uDay * 0.35 * pow(max(dot(n, normalize(sun + v)), 0.0), power);
}
// A flat surface facing up receives exactly 1, so photographs keep their true colours.
vec3 daylight(vec3 n) {
  float key = max(dot(n, normalize(vec3(-0.45, 0.8, 0.4))), 0.0) / 0.8;
  return mix(vec3(0.60, 0.585, 0.57), vec3(1.0, 1.0, 1.0), min(key, 1.15));
}
vec4 finish(vec3 c, float strength) {
  vec2 q = gl_FragCoord.xy / uView - 0.5;
  c *= 1.0 - (1.0 - uDay) * 0.9 * dot(q, q) * strength;
  c = pow(max(c, 0.0), vec3(1.0 / 2.2));
  vec3 h = fract(vec3(gl_FragCoord.xyx) * 0.1031 + fract(uTime * 0.37) * 7.0);
  h += dot(h, h.yzx + 33.33);
  float g = fract((h.x + h.y) * h.z) - 0.5;   // film grain; it also hides banding in the dark
  return vec4(c + g * mix(0.032, 0.010, uDay) * strength, 1.0);
}
