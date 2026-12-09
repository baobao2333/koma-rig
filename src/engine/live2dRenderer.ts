import type { AvatarLandmarks, AvatarModel, PhysicsState, RectNorm, RigParams, RigPart } from '../types/rig';

interface LoadedPartGPU {
  partId: string;
  imageUrl: string;
  texture: WebGLTexture;
  imgWidth: number;
  imgHeight: number;
  bounds: RectNorm;
  cols: number;
  rows: number;
  uvs: Float32Array;
  basePos: Float32Array;
  deformedPos: Float32Array;
  vertexAlphas: Float32Array;
  triIndices: Uint16Array;
  lineIndices: Uint16Array;
  posBuffer: WebGLBuffer;
  uvBuffer: WebGLBuffer;
  alphaBuffer: WebGLBuffer;
  triIndexBuffer: WebGLBuffer;
  lineIndexBuffer: WebGLBuffer;
}

export interface CameraTransform {
  panX: number; // Normalized canvas width offset
  panY: number; // Normalized canvas height offset
  zoom: number; // 0.5 .. 3.0
}

const VERT_SRC = `
  attribute vec2 a_pos;
  attribute vec2 a_uv;
  attribute float a_alpha;

  uniform vec2 u_resolution;
  uniform vec2 u_modelSize;
  uniform vec2 u_pan;
  uniform float u_zoom;

  varying vec2 v_uv;
  varying float v_alpha;

  void main() {
    // Convert normalized character coordinates [0..1] into centered pixel space
    float scale = min(u_resolution.x / u_modelSize.x, u_resolution.y / u_modelSize.y) * 0.92 * u_zoom;
    vec2 centered = (a_pos - vec2(0.5, 0.5)) * u_modelSize * scale;
    vec2 px = centered + u_resolution * 0.5 + u_pan * u_resolution;

    // Convert pixel space to WebGL clip space (-1..1, y-up)
    vec2 clip = (px / u_resolution) * 2.0 - 1.0;
    gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
    v_uv = a_uv;
    v_alpha = a_alpha;
  }
`;

const FRAG_SRC = `
  precision mediump float;
  uniform sampler2D u_tex;
  uniform float u_opacity;
  uniform int u_mode; // 0 = textured part, 1 = wireframe overlay, 2 = cheek blush glow
  uniform vec4 u_color;

  varying vec2 v_uv;
  varying float v_alpha;

  void main() {
    if (u_mode == 1) {
      gl_FragColor = vec4(u_color.rgb, u_color.a * v_alpha);
      return;
    }
    if (u_mode == 2) {
      float d = length(v_uv * 2.0 - 1.0);
      float glow = smoothstep(1.0, 0.0, d);
      glow = glow * glow;
      gl_FragColor = vec4(u_color.rgb, u_color.a * glow * u_opacity);
      return;
    }
    vec4 texColor = texture2D(u_tex, v_uv);
    float finalAlpha = texColor.a * u_opacity * v_alpha;
    if (finalAlpha < 0.004) discard;
    gl_FragColor = vec4(texColor.rgb, finalAlpha);
  }
`;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function compileShader(gl: WebGLRenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error('Unable to create WebGL shader');
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`Shader compile error: ${info}`);
  }
  return shader;
}

/**
 * Compute tight alpha bounding box and non-empty cell occupancy so the ArtMesh
 * hugs painted Live2D parts tightly (making deformation & wireframe display crisp).
 */
function analyzePartTexture(
  img: HTMLImageElement,
  cols: number,
  rows: number
): { bounds: RectNorm; activeCells: Uint8Array } {
  const sampleW = 192;
  const sampleH = Math.max(64, Math.round((img.height / Math.max(1, img.width)) * sampleW));
  const c = document.createElement('canvas');
  c.width = sampleW;
  c.height = sampleH;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    return {
      bounds: { x: 0, y: 0, w: 1, h: 1 },
      activeCells: new Uint8Array(cols * rows).fill(1),
    };
  }
  ctx.clearRect(0, 0, sampleW, sampleH);
  ctx.drawImage(img, 0, 0, sampleW, sampleH);
  const data = ctx.getImageData(0, 0, sampleW, sampleH).data;

  let minX = sampleW;
  let minY = sampleH;
  let maxX = 0;
  let maxY = 0;
  let found = false;

  for (let y = 0; y < sampleH; y++) {
    for (let x = 0; x < sampleW; x++) {
      const a = data[(y * sampleW + x) * 4 + 3];
      if (a > 12) {
        found = true;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (!found) {
    return {
      bounds: { x: 0, y: 0, w: 1, h: 1 },
      activeCells: new Uint8Array(cols * rows),
    };
  }

  const padX = Math.max(2, Math.round(sampleW * 0.015));
  const padY = Math.max(2, Math.round(sampleH * 0.015));
  minX = Math.max(0, minX - padX);
  minY = Math.max(0, minY - padY);
  maxX = Math.min(sampleW - 1, maxX + padX);
  maxY = Math.min(sampleH - 1, maxY + padY);

  const bounds: RectNorm = {
    x: minX / sampleW,
    y: minY / sampleH,
    w: Math.max(0.02, (maxX - minX + 1) / sampleW),
    h: Math.max(0.02, (maxY - minY + 1) / sampleH),
  };

  // Determine which cells contain non-transparent pixels (with 1-cell halo padding)
  const rawCells = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    const sy0 = Math.floor((bounds.y + (r / rows) * bounds.h) * sampleH);
    const sy1 = Math.min(sampleH, Math.ceil((bounds.y + ((r + 1) / rows) * bounds.h) * sampleH));
    for (let col = 0; col < cols; col++) {
      const sx0 = Math.floor((bounds.x + (col / cols) * bounds.w) * sampleW);
      const sx1 = Math.min(sampleW, Math.ceil((bounds.x + ((col + 1) / cols) * bounds.w) * sampleW));
      let hasPixel = false;
      for (let py = sy0; py < sy1 && !hasPixel; py++) {
        for (let px = sx0; px < sx1; px++) {
          if (data[(py * sampleW + px) * 4 + 3] > 8) {
            hasPixel = true;
            break;
          }
        }
      }
      if (hasPixel) rawCells[r * cols + col] = 1;
    }
  }

  // Dilate active cells by 1 neighbor to ensure soft anti-aliased fringes are never clipped
  const activeCells = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let col = 0; col < cols; col++) {
      let on = 0;
      for (let dr = -1; dr <= 1 && !on; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = r + dr;
          const nc = col + dc;
          if (nr >= 0 && nr < rows && nc >= 0 && nc < cols && rawCells[nr * cols + nc]) {
            on = 1;
            break;
          }
        }
      }
      activeCells[r * cols + col] = on;
    }
  }

  return { bounds, activeCells };
}

export class Live2DWebGLRenderer {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext;
  private program: WebGLProgram;
  private locPos: number;
  private locUv: number;
  private locAlpha: number;
  private uResolution: WebGLUniformLocation | null;
  private uModelSize: WebGLUniformLocation | null;
  private uPan: WebGLUniformLocation | null;
  private uZoom: WebGLUniformLocation | null;
  private uOpacity: WebGLUniformLocation | null;
  private uMode: WebGLUniformLocation | null;
  private uColor: WebGLUniformLocation | null;
  private uTex: WebGLUniformLocation | null;

  private partCache = new Map<string, LoadedPartGPU>();
  private loadingKeys = new Set<string>();

  // Shared quad buffers for procedural cheek blush glow
  private blushPosBuf: WebGLBuffer;
  private blushUvBuf: WebGLBuffer;
  private blushAlphaBuf: WebGLBuffer;
  private blushIdxBuf: WebGLBuffer;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    const gl = canvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
      antialias: true,
      preserveDrawingBuffer: false,
    });
    if (!gl) {
      throw new Error('WebGL is not supported in this browser.');
    }
    this.gl = gl;

    const vs = compileShader(gl, gl.VERTEX_SHADER, VERT_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAG_SRC);
    const program = gl.createProgram()!;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
    }
    this.program = program;
    gl.useProgram(program);

    this.locPos = gl.getAttribLocation(program, 'a_pos');
    this.locUv = gl.getAttribLocation(program, 'a_uv');
    this.locAlpha = gl.getAttribLocation(program, 'a_alpha');

    this.uResolution = gl.getUniformLocation(program, 'u_resolution');
    this.uModelSize = gl.getUniformLocation(program, 'u_modelSize');
    this.uPan = gl.getUniformLocation(program, 'u_pan');
    this.uZoom = gl.getUniformLocation(program, 'u_zoom');
    this.uOpacity = gl.getUniformLocation(program, 'u_opacity');
    this.uMode = gl.getUniformLocation(program, 'u_mode');
    this.uColor = gl.getUniformLocation(program, 'u_color');
    this.uTex = gl.getUniformLocation(program, 'u_tex');

    // Setup blush quad buffers
    this.blushPosBuf = gl.createBuffer()!;
    this.blushUvBuf = gl.createBuffer()!;
    this.blushAlphaBuf = gl.createBuffer()!;
    this.blushIdxBuf = gl.createBuffer()!;

    gl.bindBuffer(gl.ARRAY_BUFFER, this.blushUvBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.blushAlphaBuf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([1, 1, 1, 1]), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.blushIdxBuf);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array([0, 1, 2, 1, 3, 2]), gl.STATIC_DRAW);

    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  public syncParts(parts: RigPart[]): void {
    const neededKeys = new Set(parts.map((p) => `${p.id}::${p.imageUrl}`));

    // Cleanup removed parts
    for (const [key, gpu] of this.partCache.entries()) {
      if (!neededKeys.has(key)) {
        this.disposePartGPU(gpu);
        this.partCache.delete(key);
      }
    }

    // Load new parts
    for (const part of parts) {
      const key = `${part.id}::${part.imageUrl}`;
      if (this.partCache.has(key) || this.loadingKeys.has(key)) continue;
      this.loadingKeys.add(key);

      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.loadingKeys.delete(key);
        const gpu = this.createPartGPU(part, img);
        this.partCache.set(key, gpu);
      };
      img.onerror = () => {
        this.loadingKeys.delete(key);
      };
      img.src = part.imageUrl;
    }
  }

  private createPartGPU(part: RigPart, img: HTMLImageElement): LoadedPartGPU {
    const gl = this.gl;
    const cols = Math.max(4, Math.min(28, part.meshCols || 14));
    const rows = Math.max(4, Math.min(28, part.meshRows || 14));
    const { bounds, activeCells } = analyzePartTexture(img, cols, rows);

    const numVerts = (cols + 1) * (rows + 1);
    const basePos = new Float32Array(numVerts * 2);
    const deformedPos = new Float32Array(numVerts * 2);
    const uvs = new Float32Array(numVerts * 2);
    const vertexAlphas = new Float32Array(numVerts);
    vertexAlphas.fill(1.0);

    let vi = 0;
    for (let r = 0; r <= rows; r++) {
      const v = bounds.y + (r / rows) * bounds.h;
      for (let c = 0; c <= cols; c++) {
        const u = bounds.x + (c / cols) * bounds.w;
        basePos[vi * 2] = u;
        basePos[vi * 2 + 1] = v;
        deformedPos[vi * 2] = u;
        deformedPos[vi * 2 + 1] = v;
        uvs[vi * 2] = u;
        uvs[vi * 2 + 1] = v;
        vi++;
      }
    }

    const triList: number[] = [];
    const lineList: number[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!activeCells[r * cols + c]) continue;
        const tl = r * (cols + 1) + c;
        const tr = tl + 1;
        const bl = (r + 1) * (cols + 1) + c;
        const br = bl + 1;
        triList.push(tl, tr, bl, tr, br, bl);
        lineList.push(tl, tr, tr, br, br, bl, bl, tl, tl, br);
      }
    }

    const texture = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);

    const posBuffer = gl.createBuffer()!;
    const uvBuffer = gl.createBuffer()!;
    const alphaBuffer = gl.createBuffer()!;
    const triIndexBuffer = gl.createBuffer()!;
    const lineIndexBuffer = gl.createBuffer()!;

    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);

    const triIndices = new Uint16Array(triList);
    const lineIndices = new Uint16Array(lineList);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, triIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, triIndices, gl.STATIC_DRAW);

    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineIndexBuffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lineIndices, gl.STATIC_DRAW);

    return {
      partId: part.id,
      imageUrl: part.imageUrl,
      texture,
      imgWidth: img.naturalWidth || 864,
      imgHeight: img.naturalHeight || 1152,
      bounds,
      cols,
      rows,
      uvs,
      basePos,
      deformedPos,
      vertexAlphas,
      triIndices,
      lineIndices,
      posBuffer,
      uvBuffer,
      alphaBuffer,
      triIndexBuffer,
      lineIndexBuffer,
    };
  }

  private disposePartGPU(gpu: LoadedPartGPU): void {
    const gl = this.gl;
    gl.deleteTexture(gpu.texture);
    gl.deleteBuffer(gpu.posBuffer);
    gl.deleteBuffer(gpu.uvBuffer);
    gl.deleteBuffer(gpu.alphaBuffer);
    gl.deleteBuffer(gpu.triIndexBuffer);
    gl.deleteBuffer(gpu.lineIndexBuffer);
  }

  public resize(width: number, height: number, dpr: number): void {
    const targetW = Math.max(1, Math.round(width * dpr));
    const targetH = Math.max(1, Math.round(height * dpr));
    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
    this.gl.viewport(0, 0, targetW, targetH);
  }

  public render(
    model: AvatarModel,
    params: RigParams,
    physics: PhysicsState,
    camera: CameraTransform,
    options: { showMesh: boolean; highlightedPartId: string | null }
  ): void {
    const gl = this.gl;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.program);

    const w = this.canvas.width;
    const h = this.canvas.height;
    gl.uniform2f(this.uResolution, w, h);
    gl.uniform2f(this.uModelSize, model.width || 864, model.height || 1152);
    gl.uniform2f(this.uPan, camera.panX, camera.panY);
    gl.uniform1f(this.uZoom, camera.zoom);
    gl.uniform1i(this.uTex, 0);

    gl.enableVertexAttribArray(this.locPos);
    gl.enableVertexAttribArray(this.locUv);
    gl.enableVertexAttribArray(this.locAlpha);

    const sortedParts = [...model.parts].sort((a, b) => a.zIndex - b.zIndex);
    let blushDrawn = false;

    for (const part of sortedParts) {
      // Draw procedural rosy cheek blush right above head_base and underneath eyes/front hair
      const shouldDrawBlush =
        model.createdWith === 'local-smart' ? params.cheekBlush > 0.25 : params.cheekBlush > 0.02;
      if (!blushDrawn && part.zIndex > 45 && shouldDrawBlush) {
        this.drawCheekBlush(model.landmarks, params, physics);
        blushDrawn = true;
      }

      if (!part.visible || part.opacity <= 0.005) continue;

      const key = `${part.id}::${part.imageUrl}`;
      const gpu = this.partCache.get(key);
      if (!gpu || gpu.triIndices.length === 0) continue;

      const partOpacity = this.computePartDeformation(gpu, part, model.landmarks, params, physics);
      if (partOpacity <= 0.004) continue;

      // Upload deformed vertex positions & per-vertex alpha mask
      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.posBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.deformedPos, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.uvBuffer);
      gl.vertexAttribPointer(this.locUv, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, gpu.alphaBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, gpu.vertexAlphas, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(this.locAlpha, 1, gl.FLOAT, false, 0, 0);

      // Draw textured triangle mesh
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, gpu.texture);
      gl.uniform1i(this.uMode, 0);
      gl.uniform1f(this.uOpacity, partOpacity);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.triIndexBuffer);
      gl.drawElements(gl.TRIANGLES, gpu.triIndices.length, gl.UNSIGNED_SHORT, 0);

      // Optional ArtMesh wireframe overlay (either global toggle or hovered/selected part highlight)
      const isHighlighted = options.highlightedPartId === part.id;
      if (options.showMesh || isHighlighted) {
        gl.uniform1i(this.uMode, 1);
        gl.uniform1f(this.uOpacity, 1.0);
        if (isHighlighted) {
          gl.uniform4f(this.uColor, 0.91, 0.36, 0.16, 0.85); // Vermilion highlight
        } else {
          // Crisp architectural drafting colors by depth (Cobalt Indigo / Teal / Warm Vermilion)
          if (part.depth < -0.25) {
            gl.uniform4f(this.uColor, 0.05, 0.58, 0.53, 0.36); // Deep Teal for back/side hair
          } else if (part.role === 'body') {
            gl.uniform4f(this.uColor, 0.85, 0.39, 0.18, 0.34); // Persimmon for body
          } else {
            gl.uniform4f(this.uColor, 0.15, 0.31, 0.86, 0.42); // Cobalt Indigo for head/face/bangs
          }
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gpu.lineIndexBuffer);
        gl.drawElements(gl.LINES, gpu.lineIndices.length, gl.UNSIGNED_SHORT, 0);
      }
    }

    const shouldDrawBlushEnd =
      model.createdWith === 'local-smart' ? params.cheekBlush > 0.25 : params.cheekBlush > 0.02;
    if (!blushDrawn && shouldDrawBlushEnd) {
      this.drawCheekBlush(model.landmarks, params, physics);
    }
  }

  /**
   * Core Live2D ArtMesh vertex deformer.
   * Transforms every vertex in [0..1] normalized character space using:
   * - Body sway, twist, breathing & bust jiggle
   * - 2.5D head perspective warp (AngleX / AngleY / AngleZ + layer parallax depth)
   * - Eye blinking squash, iris gaze tracking, split-eye wink fade
   * - Eyebrow mood tilt & lift
   * - Mouth lip-sync open/close crossfade & vertical stretch
   * - Quadratic spring-damper pendulum physics for twin-tails, bangs & back hair
   */
  private computePartDeformation(
    gpu: LoadedPartGPU,
    part: RigPart,
    lm: AvatarLandmarks,
    p: RigParams,
    phys: PhysicsState
  ): number {
    const base = gpu.basePos;
    const out = gpu.deformedPos;
    const vAlpha = gpu.vertexAlphas;
    const count = base.length / 2;

    const ax = p.angleX / 30.0; // -1..1
    const ay = p.angleY / 30.0; // -1..1
    const azRad = (p.angleZ * Math.PI) / 180.0 * 0.68;
    const bodyX = p.bodyAngleX / 10.0; // -1..1
    const bodyZRad = (p.bodyAngleZ * Math.PI) / 180.0 * 0.55;

    const headBlend = part.followHead;
    const sinH = Math.sin(azRad * headBlend);
    const cosH = Math.cos(azRad * headBlend);
    const sinB = Math.sin(bodyZRad);
    const cosB = Math.cos(bodyZRad);

    // Choose pendulum state for hair, skirt & accessory physics
    let hairAngle = 0;
    let isSkirt = false;
    if (part.role === 'twin_tail_l') hairAngle = phys.hairL.angle;
    else if (part.role === 'twin_tail_r') hairAngle = phys.hairR.angle;
    else if (part.role === 'front_hair') hairAngle = phys.bangs.angle;
    else if (part.role === 'back_hair') hairAngle = phys.backHair.angle;
    else if (part.role === 'accessory') hairAngle = phys.accessory.angle;
    else if (part.role === 'skirt_front') {
      hairAngle = phys.skirtFront.angle;
      isSkirt = true;
    } else if (part.role === 'skirt_back') {
      hairAngle = phys.skirtBack.angle;
      isSkirt = true;
    }

    // Layer-level opacity modulation (crisp non-ghosting handoff for mouth & eyes)
    let layerOpacity = part.opacity;
    if (part.role === 'mouth') {
      layerOpacity *= 1.0 - smoothstep(0.05, 0.15, p.mouthOpenY);
    } else if (part.role === 'mouth_open') {
      layerOpacity *= smoothstep(0.10, 0.24, p.mouthOpenY);
    } else if (part.role === 'eye_l_pupil') {
      layerOpacity *= smoothstep(0.12, 0.30, p.eyeLOpen);
    } else if (part.role === 'eye_r_pupil') {
      layerOpacity *= smoothstep(0.12, 0.30, p.eyeROpen);
    } else if (part.role === 'eye_l') {
      layerOpacity *= smoothstep(0.03, 0.22, p.eyeLOpen);
    } else if (part.role === 'eye_r') {
      layerOpacity *= smoothstep(0.03, 0.22, p.eyeROpen);
    }

    if (layerOpacity <= 0.004) return 0;

    const bounceY = phys.bounce.offsetY * 0.042;
    const bounceSquash = 1.0 + phys.bounce.offsetY * 0.032;

    // Scale 2.5D head perspective shifts proportionally to actual face size!
    // Bust-up art has faceRadius.rx ~= 0.15 (scale = 1.0); full-body art has rx ~= 0.055 (scale ~= 0.37),
    // preventing the head from sliding off a smaller full-body neck!
    const headScale = Math.max(0.28, Math.min(1.25, lm.faceRadius.rx / 0.15));

    // Neck-spline follow parameters so the upper neck of `body` bends smoothly with head movement
    const neckRadiusX = Math.max(0.035, lm.faceRadius.rx * 1.15);
    const neckRadiusY = Math.max(0.04, lm.faceRadius.ry * 0.95);

    for (let i = 0; i < count; i++) {
      const ux = base[i * 2];
      const uy = base[i * 2 + 1];
      let x = ux;
      let y = uy;
      let alphaMul = 1.0;

      // 1) Local part expression deformations (in head-local space before head rotation)
      if (part.role === 'eye_l') {
        const ey = lm.leftEye.y + lm.leftEye.h * 0.14;
        const openScale = 0.08 + 0.92 * p.eyeLOpen;
        y = ey + (y - ey) * openScale;
      } else if (part.role === 'eye_r') {
        const ey = lm.rightEye.y + lm.rightEye.h * 0.14;
        const openScale = 0.08 + 0.92 * p.eyeROpen;
        y = ey + (y - ey) * openScale;
      } else if (part.role === 'eye_l_pupil') {
        const ey = lm.leftEye.y + lm.leftEye.h * 0.14;
        const openScale = 0.25 + 0.75 * p.eyeLOpen;
        x += p.eyeBallX * lm.leftEye.w * 0.10;
        y = ey + (y - ey) * openScale - p.eyeBallY * lm.leftEye.h * 0.09;
      } else if (part.role === 'eye_r_pupil') {
        const ey = lm.rightEye.y + lm.rightEye.h * 0.14;
        const openScale = 0.25 + 0.75 * p.eyeROpen;
        x += p.eyeBallX * lm.rightEye.w * 0.10;
        y = ey + (y - ey) * openScale - p.eyeBallY * lm.rightEye.h * 0.09;
      } else if (part.role === 'eye_closed') {
        // Independent left/right fade so WINK works seamlessly on a single closed-eyes texture!
        const isLeft = ux < lm.headCenter.x;
        const openVal = isLeft ? p.eyeLOpen : p.eyeROpen;
        alphaMul = 1.0 - smoothstep(0.06, 0.34, openVal);
        y += (1.0 - openVal) * 0.003 * headScale;
      } else if (part.role === 'eyebrows') {
        const isLeft = ux < lm.headCenter.x;
        const browCenter = isLeft ? lm.leftBrow : lm.rightBrow;
        const localX = ux - browCenter.x;
        // Lift/lower brows + furrow inward on negative browY (Tsun) or soften on positive (Surprised/Shy)
        y -= p.browY * 0.014 * headScale;
        const tiltSlope = p.browY * 0.18 * (isLeft ? -1 : 1);
        y += localX * tiltSlope;
      } else if (part.role === 'mouth_open') {
        const my = lm.mouth.y;
        const openT = smoothstep(0.1, 1.0, p.mouthOpenY);
        const scaleY = 0.48 + 0.68 * openT;
        const scaleX = 0.92 + 0.14 * openT;
        x = lm.mouth.x + (x - lm.mouth.x) * scaleX;
        y = my + (y - my) * scaleY;
      } else if (part.role === 'mouth') {
        y += p.mouthOpenY * 0.002 * headScale;
      }

      // 2) Hair, Skirt & Accessory spring-damper pendulum bend (with cloth hem wind flutter!)
      if (part.physicsWeight > 0.01 && (Math.abs(hairAngle) > 0.0001 || (isSkirt && p.wind > 0.04))) {
        const dyRoot = Math.max(0, y - part.pivot.y);
        const span = Math.max(0.22, (isSkirt ? 0.94 : 0.85) - part.pivot.y);
        const tLen = Math.min(1.28, dyRoot / span);
        const bend = tLen * tLen;

        if (isSkirt) {
          // Cloth-like multi-frequency hem wave + outward flare under wind & bounce
          const sideDist = x - part.pivot.x;
          const phaseOff = part.role === 'skirt_back' ? 1.4 : 0.0;
          const hemWaveX =
            Math.sin(phys.windPhase * 2.1 + x * 11.0 + y * 5.0 + phaseOff) *
            (0.0045 + 0.009 * p.wind) *
            bend;
          const hemWaveY =
            Math.cos(phys.windPhase * 2.4 + x * 9.5 + phaseOff) *
            (0.0022 + 0.0045 * p.wind) *
            bend;
          const flare = (Math.abs(hairAngle) * 0.045 + Math.max(0, -phys.bounce.velY) * 0.025) * bend;
          x += (hairAngle * 0.072 * bend + hemWaveX + sideDist * flare) * part.physicsWeight;
          y += (-Math.abs(hairAngle) * 0.014 * bend + hemWaveY) * part.physicsWeight;
        } else {
          const swayScale = 0.45 + 0.55 * headScale;
          const windRipple =
            p.wind > 0.05
              ? Math.sin(phys.windPhase * 1.9 + y * 9.0 + (part.role === 'twin_tail_r' ? 1.1 : 0)) *
                0.0045 *
                p.wind *
                bend *
                swayScale
              : 0;
          x += (hairAngle * 0.095 * bend * swayScale + windRipple) * part.physicsWeight;
          y -= Math.abs(hairAngle) * 0.016 * bend * swayScale * part.physicsWeight;
        }
      }

      // 3) True 3D Cylindrical/Spherical Head Projection + Head Roll around headPivot
      // Using real spherical coordinates on the face radius (Rx, Ry) guarantees by identity
      // |R * sin(phi + theta)| <= R, so eyes/lashes/brows/mouth NEVER slide outside the face silhouette!
      if (headBlend > 0.001) {
        const hx = x - lm.headCenter.x;
        const hy = y - lm.headCenter.y;
        const headScale = Math.max(0.28, Math.min(1.25, lm.faceRadius.rx / 0.15));
    const Rx = Math.max(0.04, lm.faceRadius.rx);
        const Ry = Math.max(0.045, lm.faceRadius.ry);

        const isFaceFeature =
          part.role === 'eye_l' ||
          part.role === 'eye_r' ||
          part.role === 'eye_l_pupil' ||
          part.role === 'eye_r_pupil' ||
          part.role === 'eye_closed' ||
          part.role === 'eyebrows' ||
          part.role === 'mouth' ||
          part.role === 'mouth_open';

        if (isFaceFeature) {
          // Project facial features onto the inner face ellipsoid (0.86 * Rx, 0.88 * Ry)
          // with calibrated anime Live2D yaw (±10.5°) & pitch (±9°), guaranteeing clean cheek margin!
          const innerRx = Rx * 0.88;
          const innerRy = Ry * 0.90;
          const yaw = ax * 0.185 * headBlend;
          const pitch = ay * 0.16 * headBlend;
          const cosY = Math.cos(yaw);
          const sinY = Math.sin(yaw);
          const cosP = Math.cos(pitch);
          const sinP = Math.sin(pitch);

          const nxEll = Math.max(-0.95, Math.min(0.95, hx / innerRx));
          const nyEll = Math.max(-0.95, Math.min(0.95, hy / innerRy));
          const zX = innerRx * Math.sqrt(Math.max(0.05, 1.0 - nxEll * nxEll));
          const zY = innerRy * Math.sqrt(Math.max(0.05, 1.0 - nyEll * nyEll));

          const projHx = hx * cosY + zX * sinY;
          const projHy = hy * cosP - zY * sinP;

          const headBoxShiftX = ax * 0.005 * headScale * headBlend;
          const headBoxShiftY = -ay * 0.004 * headScale * headBlend;
          const curveY = -ax * projHx * 0.09 * headBlend;

          x = lm.headCenter.x + projHx + headBoxShiftX;
          y = lm.headCenter.y + projHy + headBoxShiftY + curveY;
        } else if (part.role === 'head_base') {
          const shiftX = ax * 0.005 * headScale * headBlend;
          const shiftY = -ay * 0.004 * headScale * headBlend;
          const curveY = -ax * hx * 0.08 * headBlend;
          x += shiftX + ax * hy * 0.022 * headBlend;
          y += shiftY + curveY;
        } else {
          const depthShiftX = ax * (0.022 * part.depth + 0.005) * headScale * headBlend;
          const depthShiftY = -ay * (0.017 * part.depth + 0.004) * headScale * headBlend;
          const foreshortenX = -ax * Math.abs(hx) * 0.05 * headBlend + ax * hy * 0.02 * headBlend;
          const curveY = -ax * hx * 0.08 * headBlend + ay * Math.abs(hx) * 0.04 * headBlend;
          x += depthShiftX + foreshortenX;
          y += depthShiftY + curveY;
        }

        // Rotate around neck pivot (headPivot)
        const rx = x - lm.headPivot.x;
        const ry = y - lm.headPivot.y;
        x = lm.headPivot.x + rx * cosH - ry * sinH;
        y = lm.headPivot.y + rx * sinH + ry * cosH;
      }

      // 4) Body Breathing, Bust Physics, Soft Neck-Spline Follow & Torso Sway
      const torsoWeight = smoothstep(lm.headPivot.y - 0.04, lm.headPivot.y + 0.12, uy);
      if (part.role === 'body') {
        // Soft neck-spline deformer: upper neck/chin-plug vertices of `body` gently follow head pitch/yaw
        // so the neck stays seamlessly attached even when looking far up, down, or sideways!
        const ndx = (ux - lm.headPivot.x) / neckRadiusX;
        const ndy = (uy - (lm.headPivot.y - neckRadiusY * 0.15)) / neckRadiusY;
        const nDist2 = ndx * ndx + ndy * ndy;
        if (nDist2 < 2.6 && uy < lm.headPivot.y + neckRadiusY * 0.65) {
          const neckInf = Math.exp(-nDist2 * 1.35) * smoothstep(lm.headPivot.y + neckRadiusY * 0.6, lm.headPivot.y - neckRadiusY * 0.35, uy);
          x += ax * 0.009 * headScale * neckInf;
          y -= ay * 0.007 * headScale * neckInf;
        }

        // Bust secondary spring deformer (localized Gaussian around bustCenter)
        const bx = (ux - lm.bustCenter.x) / Math.max(0.06, lm.bustCenter.w * 0.65);
        const by = (uy - lm.bustCenter.y) / Math.max(0.06, lm.bustCenter.h * 0.65);
        const bDist2 = bx * bx + by * by;
        if (bDist2 < 2.8) {
          const bInf = Math.exp(-bDist2 * 1.45);
          x += phys.bust.offsetX * 0.08 * bInf;
          y += phys.bust.offsetY * 0.095 * bInf;
        }
        // Subtle torso breathing expansion
        x += (ux - 0.5) * p.breath * 0.015 * torsoWeight;
        y -= p.breath * 0.0085 * torsoWeight;
      } else {
        // Head & hair ride gently on top of shoulder breathing rise
        y -= p.breath * 0.0075;
      }

      // 5) Global Body Sway (BodyAngleX / BodyAngleZ) around lower-center spine pivot (0.5, 0.98)
      {
        const spineX = 0.5;
        const spineY = 0.98;
        const sx = x - spineX;
        const sy = y - spineY;
        const liftFactor = Math.max(0, 1.0 - uy);
        const leanX = bodyX * 0.042 * liftFactor;
        x = spineX + sx * cosB - sy * sinB + leanX;
        y = spineY + sx * sinB + sy * cosB;
      }

      // 6) Click Bounce ("ぴょん") global hop & elastic stretch
      y = 0.98 + (y - 0.98) * bounceSquash + bounceY;

      out[i * 2] = x;
      out[i * 2 + 1] = y;
      vAlpha[i] = alphaMul;
    }

    return layerOpacity;
  }

  /**
   * Renders soft rosy anime cheek blush patches right over the deformed cheek landmarks.
   */
  private drawCheekBlush(lm: AvatarLandmarks, p: RigParams, phys: PhysicsState): void {
    const gl = this.gl;
    const ax = p.angleX / 30.0;
    const ay = p.angleY / 30.0;
    const azRad = (p.angleZ * Math.PI) / 180.0 * 0.68;
    const bodyZRad = (p.bodyAngleZ * Math.PI) / 180.0 * 0.55;
    const cosH = Math.cos(azRad);
    const sinH = Math.sin(azRad);
    const cosB = Math.cos(bodyZRad);
    const sinB = Math.sin(bodyZRad);

    const cheeks = [lm.leftCheek, lm.rightCheek];
    const rx = Math.max(0.015, Math.min(0.052, lm.faceRadius.rx * 0.29));
    const ry = Math.max(0.008, Math.min(0.028, lm.faceRadius.ry * 0.17));

    gl.uniform1i(this.uMode, 2);
    gl.uniform1f(this.uOpacity, Math.min(1, p.cheekBlush * 0.52));
    gl.uniform4f(this.uColor, 1.0, 0.44, 0.56, 1.0);

    gl.bindBuffer(gl.ARRAY_BUFFER, this.blushUvBuf);
    gl.vertexAttribPointer(this.locUv, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.blushAlphaBuf);
    gl.vertexAttribPointer(this.locAlpha, 1, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.blushIdxBuf);

    const headScale = Math.max(0.28, Math.min(1.25, lm.faceRadius.rx / 0.15));
    const Rx = Math.max(0.04, lm.faceRadius.rx);
    const Ry = Math.max(0.045, lm.faceRadius.ry);
    const innerRx = Rx * 0.88;
    const innerRy = Ry * 0.90;
    const yaw = ax * 0.185;
    const pitch = ay * 0.16;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const cosP = Math.cos(pitch);
    const sinP = Math.sin(pitch);

    for (const c of cheeks) {
      const hx = c.x - lm.headCenter.x;
      const hy = c.y - lm.headCenter.y;
      const nxEll = Math.max(-0.95, Math.min(0.95, hx / innerRx));
      const nyEll = Math.max(-0.95, Math.min(0.95, hy / innerRy));
      const zX = innerRx * Math.sqrt(Math.max(0.05, 1.0 - nxEll * nxEll));
      const zY = innerRy * Math.sqrt(Math.max(0.05, 1.0 - nyEll * nyEll));
      let cx = lm.headCenter.x + hx * cosY + zX * sinY + ax * 0.005 * headScale;
      let cy = lm.headCenter.y + hy * cosP - zY * sinP - ay * 0.004 * headScale;
      const dxH = cx - lm.headPivot.x;
      const dyH = cy - lm.headPivot.y;
      cx = lm.headPivot.x + dxH * cosH - dyH * sinH;
      cy = lm.headPivot.y + dxH * sinH + dyH * cosH - p.breath * 0.0075;

      const sx = cx - 0.5;
      const sy = cy - 0.98;
      cx = 0.5 + sx * cosB - sy * sinB + (p.bodyAngleX / 10.0) * 0.042 * (1 - cy);
      cy = 0.98 + sx * sinB + sy * cosB + phys.bounce.offsetY * 0.042;

      const quad = new Float32Array([
        cx - rx, cy - ry,
        cx + rx, cy - ry,
        cx - rx, cy + ry,
        cx + rx, cy + ry,
      ]);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.blushPosBuf);
      gl.bufferData(gl.ARRAY_BUFFER, quad, gl.DYNAMIC_DRAW);
      gl.vertexAttribPointer(this.locPos, 2, gl.FLOAT, false, 0, 0);
      gl.drawElements(gl.TRIANGLES, 6, gl.UNSIGNED_SHORT, 0);
    }
  }

  public dispose(): void {
    for (const gpu of this.partCache.values()) {
      this.disposePartGPU(gpu);
    }
    this.partCache.clear();
    this.gl.deleteBuffer(this.blushPosBuf);
    this.gl.deleteBuffer(this.blushUvBuf);
    this.gl.deleteBuffer(this.blushAlphaBuf);
    this.gl.deleteBuffer(this.blushIdxBuf);
    this.gl.deleteProgram(this.program);
  }
}
