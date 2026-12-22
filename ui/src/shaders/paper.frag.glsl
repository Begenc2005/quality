// A sheet of photo paper: blank with printed words, or a print with a white border.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform vec2 uSize;
uniform float uBorder;
uniform float uPhoto;        // 0 = blank sheet, 1 = print
uniform sampler2D uBefore;
uniform sampler2D uAfter;
uniform float uDeveloped;    // 0 = original, 1 = enhanced
uniform sampler2D uWords;
uniform float uWordsAmount;
uniform float uWet;
uniform vec4 uLoupe;         // centre in sheet units, radius, strength
uniform sampler2D uSharpBefore;
uniform sampler2D uSharpAfter;
uniform vec4 uSharpArea;     // part of the picture covered by the sharp textures
uniform float uSharp;
out vec4 color;

vec3 overPaper(vec4 c, vec3 paper) { return lin(c.rgb + paper * (1.0 - c.a)); }

void main() {
  vec3 n = normalize(vNormal);
  if (!gl_FrontFacing) n = -n;
  vec2 sheet = (vUv - 0.5) * uSize;
  float fibre = texture(uNoise, sheet * 0.9).r * 0.5 + texture(uNoise, sheet * 3.1).g * 0.5;
  vec3 paperTone = vec3(0.953, 0.933, 0.890) * (0.975 + 0.035 * fibre);
  vec3 base = lin(paperTone);
  float image = 0.0;
  if (gl_FrontFacing) {
    if (uPhoto > 0.0) {
      vec2 inner = uSize - 2.0 * uBorder;
      vec2 at = sheet;
      float inLoupe = 0.0;
      if (uLoupe.w > 0.0) {
        vec2 d = sheet - uLoupe.xy;
        float r = length(d) / uLoupe.z;
        inLoupe = (1.0 - smoothstep(0.985, 1.0, r)) * uLoupe.w;
        // Glass bends the picture only near its rim, so the comparison stays exact.
        at = r < 1.0 ? sheet + d * 0.42 * smoothstep(0.74, 1.0, r) * r * uLoupe.w : sheet;
      }
      vec2 uv = at / inner + 0.5;
      vec2 px = fwidth(sheet);
      vec2 edge = inner * 0.5 - abs(at);
      image = clamp(edge.x / px.x + 0.5, 0.0, 1.0) * clamp(edge.y / px.y + 0.5, 0.0, 1.0) * uPhoto;
      vec4 before = texture(uBefore, uv), after = texture(uAfter, uv);
      vec2 s = (uv - uSharpArea.xy) / uSharpArea.zw;
      if (uSharp > 0.0 && all(greaterThan(s, vec2(0.0))) && all(lessThan(s, vec2(1.0)))) {
        before = mix(before, texture(uSharpBefore, s), uSharp);
        after = mix(after, texture(uSharpAfter, s), uSharp);
      }
      vec4 shown = mix(after, before, max(1.0 - uDeveloped, inLoupe));
      base = mix(base, overPaper(shown, paperTone), image);
    }
    if (uWordsAmount > 0.0) {
      vec4 words = texture(uWords, vUv);
      base = mix(base, lin(words.rgb / max(words.a, 0.001)), words.a * uWordsAmount);
    }
  }
  vec3 c = base * (adapted(safelight(vWorld, n), 0.66) * 1.75 * (1.0 - uDay) + daylight(n) * uDay);
  c += shine(vWorld, n, 40.0) * (0.02 + 0.05 * image + 0.35 * uWet) * (1.0 - 0.8 * uDay * (1.0 - uWet));
  color = finish(c, 1.0 - 0.75 * image);
}
