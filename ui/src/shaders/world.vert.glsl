in vec3 aPosition;
in vec3 aNormal;
in vec2 aUv;
uniform mat4 uCamera;
uniform mat4 uModel;
out vec3 vWorld;
out vec3 vNormal;
out vec2 vUv;
out vec3 vCentre;
void main() {
  vec4 w = uModel * vec4(aPosition, 1.0);
  vWorld = w.xyz;
  // Sizes are never zero, so dividing by the squared scale gives the right normal.
  vec3 s = vec3(dot(uModel[0].xyz, uModel[0].xyz), dot(uModel[1].xyz, uModel[1].xyz), dot(uModel[2].xyz, uModel[2].xyz));
  vNormal = mat3(uModel) * (aNormal / max(s, 1e-6));
  vUv = aUv;
  vCentre = uModel[3].xyz;
  gl_Position = uCamera * w;
}
