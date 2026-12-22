// One step of the wave equation. r = height, g = height one step earlier.
in vec2 vUv;
uniform sampler2D uWaves;
uniform vec2 uTexel;
uniform vec4 uTouch;   // place (uv), radius (uv), push
uniform float uAspect;
uniform float uCalm;
out vec4 color;
void main() {
  vec2 h = texture(uWaves, vUv).rg;
  float around = texture(uWaves, vUv + vec2(uTexel.x, 0.0)).r + texture(uWaves, vUv - vec2(uTexel.x, 0.0)).r
               + texture(uWaves, vUv + vec2(0.0, uTexel.y)).r + texture(uWaves, vUv - vec2(0.0, uTexel.y)).r;
  float next = h.r + (h.r - h.g) * uCalm + 0.24 * (around - 4.0 * h.r);
  next *= 0.996;
  vec2 d = (vUv - uTouch.xy) * vec2(uAspect, 1.0);
  next += uTouch.w * exp(-dot(d, d) / (uTouch.z * uTouch.z));
  color = vec4(clamp(next, -0.6, 0.6), h.r, 0.0, 1.0);
}
