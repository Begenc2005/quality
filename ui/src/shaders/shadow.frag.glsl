// The soft shadow of a rounded rectangle (or, with a full radius, of a disc).
in vec3 vWorld;
in vec3 vNormal;
in vec2 vUv;
uniform vec4 uBox;   // half width, half depth, corner radius, softness
uniform float uStrength;
uniform vec2 uQuad;  // half size of this quad
out vec4 color;
void main() {
  vec2 p = (vUv - 0.5) * 2.0 * uQuad;
  vec2 q = abs(p) - uBox.xy + uBox.z;
  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uBox.z;
  float a = 1.0 - smoothstep(-uBox.w, uBox.w, d);
  color = vec4(0.0, 0.0, 0.0, a * a * (3.0 - 2.0 * a) * uStrength);
}
