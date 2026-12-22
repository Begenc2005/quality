// The safelight lamp itself on the wall, and the thin wire of the drying line.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform float uKind;
out vec4 color;
void main() {
  if (uKind < 0.5) {
    vec2 p = (vUv - 0.5) * 2.0;
    float halo = exp(-dot(p, p) * 5.0) - 0.0067;
    vec3 c = (RED * 0.10 + AMBER * 0.012) * max(halo, 0.0) * (1.0 - uDay);
    color = vec4(pow(c, vec3(1.0 / 2.2)) * smoothstep(1.0, 0.4, length(p)), 0.0);
  } else {
    float across = abs(vUv.y - 0.5) * 2.0;
    vec3 c = vec3(0.9, 0.78, 0.66) * (0.4 + 0.9 * (1.0 - across)) * (safelight(vWorld, vec3(0.0, 0.7, 0.7)) * 1.6 * (1.0 - uDay) + uDay);
    color = finish(c, 1.0);
  }
}
