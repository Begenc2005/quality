/** Thin helpers over WebGL2. No library. */
export type GL = WebGL2RenderingContext;

export class Program {
  readonly program: WebGLProgram;
  private places = new Map<string, WebGLUniformLocation | null>();
  constructor(private gl: GL, name: string, vertex: string, fragment: string) {
    const compile = (type: number, source: string) => {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost())
        throw new Error(`${name}: ${gl.getShaderInfoLog(shader)}`);
      return shader;
    };
    this.program = gl.createProgram()!;
    gl.attachShader(this.program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(this.program, compile(gl.FRAGMENT_SHADER, fragment));
    ["aPosition", "aNormal", "aUv"].forEach((n, i) => gl.bindAttribLocation(this.program, i, n));
    gl.linkProgram(this.program);
    if (!gl.getProgramParameter(this.program, gl.LINK_STATUS) && !gl.isContextLost())
      throw new Error(`${name}: ${gl.getProgramInfoLog(this.program)}`);
  }
  use() { this.gl.useProgram(this.program); return this; }
  at(name: string) {
    let p = this.places.get(name);
    if (p === undefined) this.places.set(name, (p = this.gl.getUniformLocation(this.program, name)));
    return p;
  }
  f(name: string, ...v: number[]) {
    const p = this.at(name);
    if (!p) return this;
    if (v.length === 1) this.gl.uniform1f(p, v[0]);
    else if (v.length === 2) this.gl.uniform2f(p, v[0], v[1]);
    else if (v.length === 3) this.gl.uniform3f(p, v[0], v[1], v[2]);
    else this.gl.uniform4f(p, v[0], v[1], v[2], v[3]);
    return this;
  }
  fv4(name: string, v: Float32Array) { const p = this.at(name); if (p) this.gl.uniform4fv(p, v); return this; }
  m(name: string, v: Float32Array) { const p = this.at(name); if (p) this.gl.uniformMatrix4fv(p, false, v); return this; }
  t(name: string, unit: number, texture: WebGLTexture | null) {
    const p = this.at(name);
    if (!p) return this;
    this.gl.activeTexture(this.gl.TEXTURE0 + unit);
    this.gl.bindTexture(this.gl.TEXTURE_2D, texture);
    this.gl.uniform1i(p, unit);
    return this;
  }
}

export interface Mesh { vao: WebGLVertexArrayObject; count: number }

/** `data` holds position, normal and uv (8 numbers) per vertex. */
export function createMesh(gl: GL, data: number[], index: number[]): Mesh {
  const vao = gl.createVertexArray()!;
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
  [3, 3, 2].reduce((offset, size, i) => {
    gl.enableVertexAttribArray(i);
    gl.vertexAttribPointer(i, size, gl.FLOAT, false, 32, offset * 4);
    return offset + size;
  }, 0);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(index), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  return { vao, count: index.length };
}

export function draw(gl: GL, mesh: Mesh) {
  gl.bindVertexArray(mesh.vao);
  gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_INT, 0);
}

export interface TextureOptions { repeat?: boolean; mipmaps?: boolean; nearest?: boolean }

export function createTexture(gl: GL, options: TextureOptions = {}): WebGLTexture {
  const texture = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  const wrap = options.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, options.nearest ? gl.NEAREST : gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, options.nearest ? gl.NEAREST : options.mipmaps ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR);
  return texture;
}

export type Picture = ImageBitmap | HTMLCanvasElement | HTMLVideoElement | HTMLImageElement;

export function fillTexture(gl: GL, texture: WebGLTexture, picture: Picture, mipmaps = false) {
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, picture);
  if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
}
