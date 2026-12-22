export type Vec3 = [number, number, number];
export type Mat4 = Float32Array;

export const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const smooth = (a: number, b: number, v: number) => {
  const t = clamp((v - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

export function perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1 / Math.tan(fovY / 2);
  const m = new Float32Array(16);
  m[0] = f / aspect;
  m[5] = f;
  m[10] = (far + near) / (near - far);
  m[11] = -1;
  m[14] = (2 * far * near) / (near - far);
  return m;
}

export function multiply(a: Mat4, b: Mat4): Mat4 {
  const m = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      m[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return m;
}

/** Camera with a pitch (0 = level, negative = looking down) and no roll; it always faces -z at pitch 0. */
export function viewMatrix(eye: Vec3, pitch: number): Mat4 {
  const c = Math.cos(pitch), s = Math.sin(pitch);
  // right = x, up = (0, c, s), back = (0, -s, c)
  const m = new Float32Array(16);
  m[0] = 1;
  m[5] = c; m[9] = s;
  m[6] = -s; m[10] = c;
  m[12] = -eye[0];
  m[13] = -(c * eye[1] + s * eye[2]);
  m[14] = -(-s * eye[1] + c * eye[2]);
  m[15] = 1;
  return m;
}

/** Object transform: scale, then tilt about x, then turn about y, then roll about z, then move. */
export function place(p: Vec3, size: Vec3 = [1, 1, 1], turn = 0, tilt = 0, roll = 0): Mat4 {
  const cy = Math.cos(turn), sy = Math.sin(turn), cx = Math.cos(tilt), sx = Math.sin(tilt), cz = Math.cos(roll), sz = Math.sin(roll);
  // R = Rz * Ry * Rx
  const r = [
    cz * cy, sz * cy, -sy,
    cz * sy * sx - sz * cx, sz * sy * sx + cz * cx, cy * sx,
    cz * sy * cx + sz * sx, sz * sy * cx - cz * sx, cy * cx,
  ];
  const m = new Float32Array(16);
  for (let c = 0; c < 3; c++) for (let k = 0; k < 3; k++) m[c * 4 + k] = r[c * 3 + k] * size[c];
  m[12] = p[0]; m[13] = p[1]; m[14] = p[2]; m[15] = 1;
  return m;
}

export function transform(m: Mat4, p: Vec3): Vec3 {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ];
}
