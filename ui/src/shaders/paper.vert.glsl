in vec3 aPosition;   // x and z in -0.5 .. 0.5
in vec3 aNormal;
in vec2 aUv;
uniform mat4 uCamera;
uniform mat4 uModel;
uniform vec2 uSize;
uniform float uCurl;
uniform float uWave;
uniform float uTime;
out vec3 vWorld;
out vec3 vNormal;
out vec2 vUv;
float lift(vec2 p) {
  vec2 q = p * 2.0;
  float corners = q.x * q.x * q.y * q.y;
  return uCurl * (0.35 * q.x * q.x + 0.65 * corners) + uWave * 0.06 * sin(q.y * 2.6 + uTime * 2.1) * (q.y + 1.0) * 0.5;
}
void main() {
  vec2 p = aPosition.xz;
  float e = 0.01;
  float h = lift(p);
  vec3 local = vec3(p.x * uSize.x, h, p.y * uSize.y);
  vec3 tx = vec3(2.0 * e * uSize.x, lift(p + vec2(e, 0.0)) - lift(p - vec2(e, 0.0)), 0.0);
  vec3 tz = vec3(0.0, lift(p + vec2(0.0, e)) - lift(p - vec2(0.0, e)), 2.0 * e * uSize.y);
  vec4 w = uModel * vec4(local, 1.0);
  vWorld = w.xyz;
  vNormal = mat3(uModel) * normalize(cross(tz, tx));
  vUv = aUv;
  gl_Position = uCamera * w;
}
