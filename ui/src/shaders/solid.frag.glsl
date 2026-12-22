// Objects on the bench: metal, bakelite, wood, enamel and coloured gel.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
in vec3 vCentre;
uniform vec4 uColor;
uniform float uGloss;
uniform float uMetal;
uniform float uGlow;
uniform sampler2D uFace;
uniform float uFaceAmount;
uniform float uKnurl;
uniform float uAdapt;
uniform float uLevel;
out vec4 color;

void main() {
  vec3 p = vWorld, n = normalize(vNormal), v = normalize(uEye - p);
  if (uKnurl > 0.0) {
    float k = sin(vUv.x * uKnurl);
    n = normalize(n + vec3(-n.z, 0.0, n.x) * k * 0.55 * step(abs(n.y), 0.5));
  }
  vec3 base = lin(uColor.rgb);
  float wear = texture(uNoise, vUv * 0.37 + 0.13).r;
  base *= 0.88 + 0.24 * wear;
  float alpha = uColor.a;
  if (uFaceAmount > 0.0 && vUv.x <= 1.0)   // only the lid carries the printed face
  {
    vec4 face = texture(uFace, vUv);
    vec3 ink = lin(face.rgb / max(face.a, 0.001));
    base = mix(base, ink, face.a * uFaceAmount);
    alpha = max(alpha, face.a * uFaceAmount);
  }
  vec3 lit = adapted(safelight(p, n), uAdapt) * 1.35 * (1.0 - uDay) + daylight(n) * uDay;
  base *= uLevel;
  vec3 c = base * lit * (1.0 - 0.55 * uMetal);
  vec3 r = reflect(-v, n);
  // A simple room to reflect: dark with a warm band of light above.
  float sky = smoothstep(-0.1, 0.9, r.y);
  vec3 room = mix(vec3(0.004), mix(RED, AMBER, sky) * 0.5 * sky * sky, 1.0 - uDay) + uDay * vec3(0.8) * sky;
  float rim = pow(1.0 - max(dot(n, v), 0.0), 4.0);
  c += (uMetal * base * 1.6 + uGloss * (0.04 + 0.5 * rim)) * room;
  c += shine(p, n, mix(18.0, 90.0, uGloss)) * (uGloss * 0.5 + uMetal * 0.6);
  if (uGloss > 0.95) {
    // Polished glass mirrors the lamp above it.
    vec3 seen = reflect(normalize(vCentre - uEye), vec3(0.0, 1.0, 0.0));
    vec3 l = vCentre + seen * 5.0 + vec3(-0.9, 0.0, -0.5) - p;
    float along = max(dot(l, r), 0.0), miss = length((l - r * along) * vec3(1.0, 1.0, 1.35));
    c += (AMBER * 0.9 * (1.0 - smoothstep(0.62, 0.74, miss)) + RED * 0.22 * (1.0 - smoothstep(0.6, 3.6, miss))) * (1.0 - uDay);
    vec3 l2 = vCentre + seen * 5.0 + vec3(1.9, 0.0, 1.3) - p;
    float miss2 = length(l2 - r * max(dot(l2, r), 0.0));
    c += RED * 0.30 * (1.0 - smoothstep(0.25, 0.4, miss2)) * (1.0 - uDay);
  }
  c += base * uGlow;
  color = finish(c, 1.0);
  color.rgb *= alpha;
  color.a = alpha;
}
