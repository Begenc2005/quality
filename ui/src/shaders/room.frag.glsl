// The long bench top, the wall behind it and the ceiling: one surface shader.
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform float uWall;
out vec4 color;

void main() {
  vec3 p = vWorld, n = normalize(vNormal);
  vec3 dark, light;
  float gloss;
  if (uWall > 0.5) {
    float plaster = texture(uNoise, p.xy * 0.09).r * 0.6 + texture(uNoise, p.xy * 0.41).g * 0.4;
    dark = vec3(0.036, 0.030, 0.029) * (0.6 + 0.8 * plaster);
    light = lin(vec3(0.93, 0.915, 0.88)) * (0.94 + 0.08 * plaster);
    n = normalize(n + vec3(plaster - 0.5, texture(uNoise, p.yx * 0.23).b - 0.5, 0.0) * 0.12);
    // Shelf line where the bench meets the wall.
    dark *= 0.35 + 0.65 * smoothstep(0.0, 0.9, p.y);
    light *= 0.8 + 0.2 * smoothstep(0.0, 0.9, p.y);
    gloss = 0.0;
  } else {
    vec2 q = p.xz;
    float broad = texture(uNoise, q * vec2(0.016, 0.21)).r;
    float grain = texture(uNoise, q * vec2(0.05, 1.7) + broad * 0.12).g;
    float pores = texture(uNoise, q * vec2(0.35, 4.6)).b;
    float cloud = texture(uNoise, q * 0.045).a;
    float wood = 0.45 * broad + 0.4 * grain + 0.25 * pores;
    // Boards run along the bench.
    float board = q.y / 1.7 + 0.42;
    float gap = smoothstep(0.0, 0.012, abs(fract(board) - 0.5) - 0.488);
    wood += (fract(sin(floor(board + 0.5) * 12.98) * 43758.5) - 0.5) * 0.22;
    dark = mix(vec3(0.010, 0.007, 0.006), vec3(0.070, 0.043, 0.034), wood) * (0.75 + 0.5 * cloud);
    // Rings left by wet bottles.
    float ring = abs(length(q - vec2(-1.9, -2.6)) - 0.55);
    float ring2 = abs(length(q - vec2(3.9, 1.7)) - 0.62);
    dark *= 1.0 - 0.35 * smoothstep(0.05, 0.0, min(ring, ring2)) * smoothstep(0.35, 0.6, cloud + grain * 0.3);
    dark *= 1.0 - 0.8 * gap;
    // From x = 11 on the bench top is pale stone: the finishing table.
    float veins = texture(uNoise, q * 0.07 + texture(uNoise, q * 0.03).rg * 0.35).r;
    vec3 stone = lin(vec3(0.945, 0.925, 0.88)) * (0.955 + 0.06 * veins + 0.03 * (pores - 0.5));
    float side = smoothstep(11.0, 11.03, p.x);
    light = mix(lin(vec3(0.80, 0.70, 0.58)) * (0.75 + 0.5 * wood) * (1.0 - 0.4 * gap), stone, side);
    dark = mix(dark, stone * 0.24, side);
    float seam = smoothstep(0.05, 0.0, abs(p.x - 11.0));
    dark *= 1.0 - 0.6 * seam;
    light *= 1.0 - 0.25 * seam;
    n = normalize(n + vec3(pores - 0.5, 0.0, grain - 0.5) * 0.05 * uFine);
    gloss = 0.05 * (0.5 + cloud) * (1.0 - gap);
  }
  vec3 c = dark * safelight(p, n) * 1.5 * (1.0 - uDay) + light * daylight(n) * uDay;
  if (gloss > 0.0) c += shine(p, n, 26.0) * gloss * (1.0 - 0.8 * uDay);
  color = finish(c, 1.0);
}
