// The metal rim and the highlights of the loupe. The picture inside is drawn by the print itself.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform float uShown;
out vec4 color;
void main() {
  vec2 p = (vUv - 0.5) * 2.7;
  float r = length(p), px = fwidth(r);
  vec2 dir = p / max(r, 0.001);
  float lit = dot(dir, normalize(vec2(-0.5, -0.85)));
  vec4 c = vec4(0.0);
  float shade = 1.0 - smoothstep(0.9, 1.33, length(p - vec2(0.05, 0.10)));
  c = vec4(0.0, 0.0, 0.0, shade * 0.38 * step(1.0, r));
  float inner = 1.0 - smoothstep(1.0 - px, 1.0, r);
  if (inner > 0.0) {
    float edge = smoothstep(0.80, 1.0, r);
    float spot = smoothstep(0.30, 0.0, abs(r - 0.86) * 5.0) * smoothstep(0.55, 1.0, lit);
    float back = smoothstep(0.30, 0.0, abs(r - 0.90) * 7.0) * smoothstep(0.75, 1.0, -lit);
    vec4 g = vec4(0.0, 0.0, 0.0, edge * edge * 0.42);
    g += vec4(vec3(0.75 * spot + 0.35 * back), 0.0);
    c = mix(c, g, inner);
  }
  float band = smoothstep(1.0 - px, 1.0, r) * (1.0 - smoothstep(1.135, 1.135 + px, r));
  float across = (r - 1.0) / 0.135;
  float bump = across < 0.5 ? lit : -lit;
  vec3 brass = mix(vec3(0.075, 0.065, 0.058), vec3(0.62, 0.52, 0.40), smoothstep(-0.7, 1.0, bump) * 0.75);
  brass += smoothstep(0.86, 1.0, bump) * 0.35;
  brass *= 0.72 + 0.28 * smoothstep(0.0, 0.18, across) * (1.0 - smoothstep(0.82, 1.0, across));
  float knurl = 0.5 + 0.5 * sin(atan(p.y, p.x) * 150.0);
  brass *= 1.0 - 0.22 * knurl * smoothstep(0.55, 0.62, across);
  c = mix(c, vec4(brass, 1.0), band);
  color = c * uShown;
}
