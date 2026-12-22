import { createMesh, type GL, type Mesh } from "./gl.ts";

type P2 = [number, number];

/** Flat grid in the xz plane, one unit wide, facing up. */
export function gridMesh(gl: GL, nx: number, nz: number): Mesh {
  const data: number[] = [], index: number[] = [];
  for (let z = 0; z <= nz; z++)
    for (let x = 0; x <= nx; x++) data.push(x / nx - 0.5, 0, z / nz - 0.5, 0, 1, 0, x / nx, z / nz);
  for (let z = 0; z < nz; z++)
    for (let x = 0; x < nx; x++) {
      const a = z * (nx + 1) + x, b = a + 1, c = a + nx + 1, d = c + 1;
      index.push(a, c, b, b, c, d);
    }
  return createMesh(gl, data, index);
}

/** One unit square in the xy plane, facing +z. */
export function squareMesh(gl: GL): Mesh {
  return createMesh(gl, [
    -0.5, -0.5, 0, 0, 0, 1, 0, 0, 0.5, -0.5, 0, 0, 0, 1, 1, 0,
    0.5, 0.5, 0, 0, 0, 1, 1, 1, -0.5, 0.5, 0, 0, 0, 1, 0, 1,
  ], [0, 1, 2, 0, 2, 3]);
}

/** Outline of a rounded rectangle, or of a circle when the radius fills it. */
export function outline(w: number, d: number, radius: number, steps = 8): { p: P2; n: P2 }[] {
  const r = Math.min(radius, w / 2, d / 2);
  const points: { p: P2; n: P2 }[] = [];
  const corners: [number, number, number][] = [
    [w / 2 - r, d / 2 - r, 0], [-w / 2 + r, d / 2 - r, 1], [-w / 2 + r, -d / 2 + r, 2], [w / 2 - r, -d / 2 + r, 3],
  ];
  for (const [cx, cz, q] of corners)
    for (let i = 0; i <= steps; i++) {
      const a = ((q + i / steps) * Math.PI) / 2;
      points.push({ p: [cx + Math.cos(a) * r, cz + Math.sin(a) * r], n: [Math.cos(a), Math.sin(a)] });
    }
  return points;
}

/**
 * Sweeps a profile around an outline. Every profile point is [offset outwards, height].
 * The last profile point is closed with a lid. This one function builds the dial, the
 * lens, the tray, the filter frames and the clips.
 */
export function sweep(gl: GL, path: { p: P2; n: P2 }[], profile: P2[], lid = true, smooth = false): Mesh {
  const data: number[] = [], index: number[] = [];
  let length = 0;
  const along = path.map((q, i) => {
    const before = path[(i + path.length - 1) % path.length].p;
    if (i) length += Math.hypot(q.p[0] - before[0], q.p[1] - before[1]);
    return length;
  });
  const n = path.length;
  const last = path[0].p, end = path[n - 1].p;
  const full = length + Math.hypot(last[0] - end[0], last[1] - end[1]);
  const extentX = Math.max(...path.map((q) => Math.abs(q.p[0]))), extentZ = Math.max(...path.map((q) => Math.abs(q.p[1])));
  const facing = (s: number): P2 => {
    const [o0, y0] = profile[s], [o1, y1] = profile[s + 1], l = Math.hypot(o1 - o0, y1 - y0) || 1;
    return [(y1 - y0) / l, -(o1 - o0) / l];
  };
  // Hard edges by default; polished glass shares its normals between neighbouring rings.
  const between = (a: P2, b: P2): P2 => { const x = a[0] + b[0], y = a[1] + b[1], l = Math.hypot(x, y) || 1; return [x / l, y / l]; };
  for (let s = 0; s + 1 < profile.length; s++) {
    const [o0, y0] = profile[s], [o1, y1] = profile[s + 1], own = facing(s);
    const low = smooth && s > 0 ? between(facing(s - 1), own) : own, high = smooth ? (s + 2 < profile.length ? between(own, facing(s + 1)) : ([0, 1] as P2)) : own;
    const base = data.length / 8;
    for (let i = 0; i <= n; i++) {
      const q = path[i % n], u = i === n ? full : along[i];
      for (const [o, y, outward, up] of [[o0, y0, ...low], [o1, y1, ...high]])
        data.push(q.p[0] + q.n[0] * o, y, q.p[1] + q.n[1] * o, q.n[0] * outward, up, q.n[1] * outward, u + 10, y);   // sides use u > 1
    }
    for (let i = 0; i < n; i++) {
      const a = base + i * 2;
      index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
    }
  }
  if (lid) {
    const [o, y] = profile[profile.length - 1];
    const center = data.length / 8;
    data.push(0, y, 0, 0, 1, 0, 0.5, 0.5);
    for (let i = 0; i <= n; i++) {
      const q = path[i % n];
      const x = q.p[0] + q.n[0] * o, z = q.p[1] + q.n[1] * o;
      data.push(x, y, z, 0, 1, 0, 0.5 + x / (2 * (extentX + o)), 0.5 + z / (2 * (extentZ + o)));
    }
    for (let i = 0; i < n; i++) index.push(center, center + i + 2, center + i + 1);
  }
  return createMesh(gl, data, index);
}

/** A box with softened edges, standing on y = 0. */
export function blockMesh(gl: GL, w: number, h: number, d: number, bevel = 0.02, radius = 0.03): Mesh {
  return sweep(gl, outline(w, d, radius, 4), [
    [0, 0], [0, h - bevel], [-bevel * 0.3, h - bevel * 0.3], [-bevel, h],
  ]);
}
