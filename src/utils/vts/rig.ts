import type { AvatarLandmarks } from '../../types/rig';
import type { Layer, Tile } from './atlas';
import type { ArtMesh, Parameter, RuntimeRig, Warp } from './moc3';

const makeParam = (name: string, keys = [-1, 0, 1], initial = 0): Parameter => ({
  id: `Param${name}`, keys, initial,
});

type Point = [number, number];
type Transform = (x: number, y: number, ...values: number[]) => Point;

interface Binding {
  axes: Parameter[];
  move: Transform;
  opacity?: (...values: number[]) => number;
  drawOrder?: (...values: number[]) => number;
  mask?: number;
}

export interface RigBuildOptions {
  maxYawDeg?: number;
}

function ramp(x: number, start: number, end: number) {
  if (end <= start) return x >= end ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// Smooth C2 monotonic soft-clamp for spherical azimuth angles: prevents mesh self-folding
// past ±90° while preserving genuine near-wide / far-foreshortened 3D perspective!
function softClampAngle(angle: number, limit: number) {
  return limit * Math.tanh(angle / limit);
}

// Maps a normalized horizontal coordinate u ∈ [-∞, +∞] on a 3D spherical surface rotated by yawRad.
// Inside |u| <= 1 it performs exact monotonic spherical rotation; outside |u| > 1 it extends smoothly.
function projectSphericalU(u: number, yawRad: number, limit = 1.44): { uOut: number; zOut: number } {
  const clamped = Math.max(-0.985, Math.min(0.985, u));
  const excess = u - clamped;
  const alpha = Math.asin(clamped);
  const rotated = softClampAngle(alpha + yawRad, limit);
  const cosRot = Math.cos(rotated);
  const uOut = Math.sin(rotated) + excess * (0.35 + 0.65 * Math.max(0.15, cosRot));
  return { uOut, zOut: Math.max(0.05, cosRot) };
}

// The first parameter varies fastest. All bindings MUST follow the model's global parameter order.
function combinations(axes: Parameter[]) {
  return axes.reduce<number[][]>(
    (rows, axis) => axis.keys.flatMap((key) => rows.map((row) => [...row, key])),
    [[]]
  );
}

function grid(columns: number, rows: number, point: (u: number, v: number) => Point) {
  const positions = new Float32Array(2 * (columns + 1) * (rows + 1));
  let offset = 0;
  for (let j = 0; j <= rows; j++) {
    for (let i = 0; i <= columns; i++) {
      const [x, y] = point(i / columns, j / rows);
      positions[offset++] = x;
      positions[offset++] = y;
    }
  }
  return positions;
}

function makeWarp(id: string, parent: number, columns: number, rows: number, axes: Parameter[], move: Transform): Warp {
  const frames = combinations(axes).map((values) => grid(columns, rows, (x, y) => move(x, y, ...values)));
  return { id, parent, columns, rows, axes, frames };
}

function followsHead({ part, detached }: Layer) {
  if (detached || ['body', 'skirt_front', 'skirt_back'].includes(part.role)) return false;
  return (part.followHead ?? 1) > 0;
}

type SubpartKind =
  | 'bunny_ear_l'
  | 'bunny_ear_r'
  | 'bunny_ear_l_depth'
  | 'bunny_ear_r_depth'
  | 'human_ear_l'
  | 'human_ear_r'
  | 'halo'
  | 'nose_l'
  | 'nose_r'
  | 'hair_thickness'
  | 'hair_cast_shadow'
  | null;

function subpartKindOf(layer: Layer): SubpartKind {
  const id = layer.part.id;
  if (id.endsWith('_ear_human_l')) return 'human_ear_l';
  if (id.endsWith('_ear_human_r')) return 'human_ear_r';
  if (id.endsWith('_ear_l_depth')) return 'bunny_ear_l_depth';
  if (id.endsWith('_ear_r_depth')) return 'bunny_ear_r_depth';
  if (id.endsWith('_ear_l')) return 'bunny_ear_l';
  if (id.endsWith('_ear_r')) return 'bunny_ear_r';
  if (id.endsWith('_halo')) return 'halo';
  if (id === 'part_nose_3d_l') return 'nose_l';
  if (id === 'part_nose_3d_r') return 'nose_r';
  if (id.endsWith('_thickness')) return 'hair_thickness';
  if (id === 'part_front_hair_cast_shadow') return 'hair_cast_shadow';
  return null;
}

function isHeadSwitchableFrontLayer(layer: Layer): boolean {
  if ((layer.view ?? 'front') !== 'front') return false;
  if (layer.detached) return false;
  return [
    'back_hair',
    'head_base',
    'eye_l',
    'eye_r',
    'eye_l_pupil',
    'eye_r_pupil',
    'eye_closed',
    'eyebrows',
    'mouth',
    'mouth_open',
    'front_hair',
    'accessory',
  ].includes(layer.part.role);
}

interface WarpIndices {
  body: number;
  headRoll: number;
  depthBack: number;
  bunnyEarL: number;
  bunnyEarR: number;
  bunnyEarLDepth: number;
  bunnyEarRDepth: number;
  twinTailL: number;
  twinTailR: number;
  humanEarL: number;
  humanEarR: number;
  depthHead: number;
  depthFace: number;
  nose3d: number;
  frontThickness: number;
  depthFront: number;
  halo: number;
  sideLeftBack: number;
  sideLeftFace: number;
  sideLeftFront: number;
  sideRightBack: number;
  sideRightFace: number;
  sideRightFront: number;
}

function buildWarps(
  width: number,
  height: number,
  lm: AvatarLandmarks,
  layers: Layer[],
  hasLeftView: boolean,
  hasRightView: boolean,
  params: {
    angleX: Parameter;
    angleY: Parameter;
    angleZ: Parameter;
    torso: Parameter[];
    breath: Parameter;
  }
): { warps: Warp[]; indices: WarpIndices } {
  const aspect = width / height;
  const scale = 2 / Math.max(width, height);
  const { headPivot, headCenter, faceRadius, bustCenter } = lm;
  const rx = Math.max(0.015, faceRadius.rx);
  const ry = Math.max(0.015, faceRadius.ry);
  const neckY = headPivot.y - ry * 0.16;

  const bodyWarp = makeWarp('WarpBody', -1, 12, 26, [...params.torso, params.breath], (x, y, ax, ay, az, inhale) => {
    const upper = 1 - ramp(y, bustCenter.y, Math.max(bustCenter.y + 0.16, 0.86));
    const chest = Math.exp(-(((y - bustCenter.y) / Math.max(0.08, bustCenter.h)) ** 2));
    const dx = x - headPivot.x;
    const lean = Math.max(0, Math.max(0.6, bustCenter.y + 0.1) - y) * 0.0043 * az / aspect;
    x += upper * (lean + ax * 0.0013 - Math.abs(ax) * dx * 0.0025) + dx * chest * 0.013 * inhale;
    y += upper * (dx * aspect * 0.0042 * az - 0.0004 * ay) - (0.0016 * upper + 0.0021 * chest) * inhale;
    // With canvas flags zero, Core converts the file's downward Y to render-space upward Y.
    return [(x - 0.5) * width * scale, (y - 0.5) * height * scale];
  });

  const indices: WarpIndices = {
    body: 0,
    headRoll: -1,
    depthBack: -1,
    bunnyEarL: -1,
    bunnyEarR: -1,
    bunnyEarLDepth: -1,
    bunnyEarRDepth: -1,
    twinTailL: -1,
    twinTailR: -1,
    humanEarL: -1,
    humanEarR: -1,
    depthHead: -1,
    depthFace: -1,
    nose3d: -1,
    frontThickness: -1,
    depthFront: -1,
    halo: -1,
    sideLeftBack: -1,
    sideLeftFace: -1,
    sideLeftFront: -1,
    sideRightBack: -1,
    sideRightFace: -1,
    sideRightFront: -1,
  };

  if (!layers.some(followsHead)) return { warps: [bodyWarp], indices };

  const warps: Warp[] = [bodyWarp];

  // Level 1: Smooth head roll with neck taper so long twin-tails follow at roots and drape naturally.
  indices.headRoll = warps.length;
  warps.push(
    makeWarp('WarpHeadRoll', indices.body, 18, 28, [params.angleZ], (x, y, az) => {
      const tail = ramp(y, neckY, neckY + 3.6 * ry);
      const tx = x - headPivot.x;
      const ty = y - neckY;
      const angle = (az * Math.PI) / 380 * (1 - tail * 0.9);
      return [
        headPivot.x + tx * Math.cos(angle) - Math.min(ty, 0.45 * ry) * Math.sin(angle) / aspect,
        neckY + ty * Math.cos(angle) + tx * Math.sin(angle) * aspect,
      ];
    })
  );

  const yawPitchAxes = [params.angleX, params.angleY];
  const hasMultiView = hasLeftView || hasRightView;
  const effYawRad = (ax: number) => {
    const deg = hasMultiView ? Math.max(-38, Math.min(38, ax * 0.96)) : Math.max(-60, Math.min(60, ax));
    return (deg * Math.PI) / 180;
  };
  const effPitchRad = (ay: number) => (ay * Math.PI) / 180 * 0.62;
  // Unified coherent angular velocity tuned for compact, distortion-free 3/4 anime proportions (no long wheelbase!)
  const HEAD_YAW_GAIN = 0.62;

  // 1. Back Hair Dome: Cohesive rear hemisphere of the SAME unified 3D head sphere!
  // Keeps the outer crown silhouette seamlessly locked to front_hair (zero stair-step split / tearing),
  // while the interior rear hair strands & nape subtly counter-shift to show true solid skull thickness.
  indices.depthBack = warps.length;
  warps.push(
    makeWarp('WarpDepthBack', indices.headRoll, 22, 28, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const cosT = Math.cos(th);
      const absSin = Math.abs(sinT);
      const turnDir = sinT >= 0 ? 1 : -1;
      const top = 1 - ramp(y, neckY + 0.35 * ry, neckY + 3.4 * ry);
      const dx = x - headCenter.x;
      const dy = y - headCenter.y;
      const u = Math.max(-1.4, Math.min(1.4, dx / (rx * 1.28)));
      const v = Math.max(-1.5, Math.min(1.5, (dy + 0.35 * ry) / (ry * 1.35)));
      // Gentle back-hemisphere depth: subtle at the top crown (so front+back crown form ONE smooth dome!)
      // and fuller at the mid-back/nape (so turning reveals solid rounded rear hair volume without detaching!)
      const crownBlend = ramp(v, -1.25, -0.15);
      const zBack = Math.sqrt(Math.max(0.08, 1 - Math.min(0.92, u * u * 0.55 + v * v * 0.35)));
      // Leading far side tucks cleanly behind the far cheek; trailing side rounds smoothly without swelling wide!
      const farSide = ramp(u * turnDir, 0.15, 0.95);
      const farTuck = -turnDir * farSide * absSin * rx * 0.24;
      const trailingSide = ramp(-u * turnDir, 0.2, 0.95);
      const rearRound = -turnDir * trailingSide * crownBlend * absSin * rx * 0.08;
      const counterShift = -rx * (0.12 + 0.18 * crownBlend) * zBack * sinT;
      const nx = headCenter.x + dx * (1 - (1 - (0.86 + 0.14 * cosT)) * top) + (counterShift + farTuck + rearRound) * top;
      const ny = headCenter.y + dy * (1 - (1 - Math.cos(ph)) * 0.16 * top) + 0.26 * ry * zBack * Math.sin(ph) * top;
      return [nx, ny];
    })
  );

  // 2. Independent 3D Crown Animal Ears (Front Face + Commercial 3D Thickness Back-Wall!):
  // Rigidly mounted on the EXACT SAME unified 3D head sphere (same HEAD_YAW_GAIN) right behind the headband,
  // with graceful root-to-tip 3D curving and an extruded rear thickness shell (zOffset < 0) so the ears
  // show genuine plush 3D wall thickness instead of 0mm flat paper!
  const makeBunnyEarWarp = (id: string, sideSign: -1 | 1, zOffset = 0) =>
    makeWarp(id, indices.headRoll, 16, 22, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const cosT = Math.cos(th);
      const sockX = sideSign * 0.48 * rx;
      const sockY = -1.36 * ry;
      const sockZ = -0.06 * rx + zOffset;
      const rotSockX = sockX * cosT + sockZ * sinT;
      const rotSockZ = -sockX * sinT + sockZ * cosT;
      const depthNorm = rotSockZ / (0.55 * rx);
      const perspScale = 1 + 0.07 * depthNorm;
      const horizScale = Math.max(0.56, 0.68 + 0.32 * cosT + 0.1 * depthNorm);
      const lx = x - (headCenter.x + sockX);
      const ly = y - (headCenter.y + sockY);
      // 3-segment organic root->mid->tip curve so long drooping tips curve naturally in 3D space!
      const tipDist = Math.min(1.5, Math.hypot(lx / rx, ly / ry) / 1.4);
      const earTilt = sinT * ((depthNorm > 0 ? 0.08 : 0.16) + 0.06 * tipDist);
      const tx = lx * horizScale;
      const ty = ly * perspScale;
      const rlx = tx * Math.cos(earTilt) - ty * Math.sin(earTilt) / aspect;
      const rly = ty * Math.cos(earTilt) + tx * Math.sin(earTilt) * aspect;
      const seatY = 0.05 * ry * Math.abs(sinT);
      const nx = headCenter.x + rotSockX + rlx;
      const ny = headCenter.y + sockY + seatY + rly + 0.2 * ry * Math.sin(ph) * (0.5 - 0.5 * depthNorm) - 0.04 * ry * depthNorm * Math.abs(sinT);
      return [nx, ny];
    });

  if (layers.some((l) => subpartKindOf(l) === 'bunny_ear_l')) {
    indices.bunnyEarL = warps.length;
    warps.push(makeBunnyEarWarp('WarpBunnyEarL', -1, 0));
  }
  if (layers.some((l) => subpartKindOf(l) === 'bunny_ear_r')) {
    indices.bunnyEarR = warps.length;
    warps.push(makeBunnyEarWarp('WarpBunnyEarR', 1, 0));
  }
  if (layers.some((l) => subpartKindOf(l) === 'bunny_ear_l_depth')) {
    indices.bunnyEarLDepth = warps.length;
    warps.push(makeBunnyEarWarp('WarpBunnyEarLDepth', -1, -0.065 * rx));
  }
  if (layers.some((l) => subpartKindOf(l) === 'bunny_ear_r_depth')) {
    indices.bunnyEarRDepth = warps.length;
    warps.push(makeBunnyEarWarp('WarpBunnyEarRDepth', 1, -0.065 * rx));
  }

  // 3. Independent 3D Twin-Tails (Left & Right):
  // Rigidly socketed to the rear sides (±0.90*rx, y_root, -0.34*rx) of the unified head sphere!
  const makeTwinTailWarp = (id: string, sideSign: -1 | 1) =>
    makeWarp(id, indices.headRoll, 16, 26, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const cosT = Math.cos(th);
      const rootY = headCenter.y + 0.12 * ry;
      const rootFollow = 1 - ramp(y, rootY + 0.3 * ry, rootY + 4.8 * ry);
      const sockX = sideSign * 0.90 * rx;
      const sockZ = -0.34 * rx;
      const rotSockX = sockX * cosT + sockZ * sinT;
      const rotSockZ = -sockX * sinT + sockZ * cosT;
      const isFar = rotSockZ < -0.15 * rx;
      const shiftX = (rotSockX - sockX) * (0.35 + 0.65 * rootFollow);
      const lx = x - (headCenter.x + sockX);
      const widthScale = isFar ? 0.62 + 0.38 * cosT : 0.9 + 0.1 * cosT;
      const nx = headCenter.x + sockX + shiftX + lx * (1 - (1 - widthScale) * (0.45 + 0.55 * rootFollow));
      const ny = y + 0.16 * ry * Math.sin(ph) * rootFollow;
      return [nx, ny];
    });

  if (layers.some((l) => l.part.role === 'twin_tail_l')) {
    indices.twinTailL = warps.length;
    warps.push(makeTwinTailWarp('WarpTwinTailL', -1));
  }
  if (layers.some((l) => l.part.role === 'twin_tail_r')) {
    indices.twinTailR = warps.length;
    warps.push(makeTwinTailWarp('WarpTwinTailR', 1));
  }

  // 4. Independent 3D Human Ears (Left & Right):
  // Mounted on the sides of the unified head sphere (±0.88*rx, cy + 0.08*ry, -0.18*rx).
  const makeHumanEarWarp = (id: string, sideSign: -1 | 1) =>
    makeWarp(id, indices.headRoll, 10, 12, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const cosT = Math.cos(th);
      const sockX = sideSign * 0.88 * rx;
      const sockZ = -0.18 * rx;
      const rotSockX = sockX * cosT + sockZ * sinT;
      const rotSockZ = -sockX * sinT + sockZ * cosT;
      const near = rotSockZ > 0 ? 1 : 0;
      const lx = x - (headCenter.x + sockX);
      const wScale = near ? 0.96 + 0.14 * Math.abs(sinT) : 0.45 + 0.55 * cosT;
      const nx = headCenter.x + rotSockX + lx * wScale;
      const ny = y + 0.18 * ry * Math.sin(ph);
      return [nx, ny];
    });

  if (layers.some((l) => subpartKindOf(l) === 'human_ear_l')) {
    indices.humanEarL = warps.length;
    warps.push(makeHumanEarWarp('WarpHumanEarL', -1));
  }
  if (layers.some((l) => subpartKindOf(l) === 'human_ear_r')) {
    indices.humanEarR = warps.length;
    warps.push(makeHumanEarWarp('WarpHumanEarR', 1));
  }

  // 5. Head Base: Core of the unified 3D head with natural gentle anime facial-plane curvature!
  // Uses a wider frontal radius (1.40*rx) so the face reads as a real human/anime face rather than a rubber beachball.
  indices.depthHead = warps.length;
  warps.push(
    makeWarp('WarpDepthHead', indices.headRoll, 28, 32, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const absSin = Math.abs(sinT);
      const turnDir = sinT >= 0 ? 1 : -1;
      const top = 1 - ramp(y, neckY - 0.08 * ry, neckY + 0.85 * ry);

      const dx = x - headCenter.x;
      const dy = y - headCenter.y;
      const uRaw = dx / (rx * 1.0);
      const v = dy / (ry * 1.08);

      // Gentle anatomical front-plane curvature (1.55*rx radius -> crisp cute anime proportions, zero eye squash!)
      const faceCurveR = rx * 1.55;
      const { uOut } = projectSphericalU(dx / faceCurveR, th * 0.56, 1.46);
      const projU = (uOut * faceCurveR) / rx;

      // Anchor outer skull rim cohesively around headCenter so the head rotates cleanly over the neck
      const silhouetteHold = ramp(Math.abs(uRaw), 0.62, 1.0);
      const nearSide = uRaw * turnDir < 0 ? 1 : 0;
      const baseU = nearSide
        ? projU * (1 - silhouetteHold * 0.74) + uRaw * (silhouetteHold * 0.74)
        : projU * (1 - silhouetteHold * 0.24) + (uRaw * (0.88 + 0.12 * Math.cos(th)) + 0.2 * sinT) * (silhouetteHold * 0.24);
      let nx = headCenter.x + (uRaw * (1 - top) + baseU * top) * rx;

      // Subtle, natural anime 3/4 contour (gentle eye-socket transition + soft cheek curve, zero rubbery dent!)
      const farWeight = ramp(uRaw * turnDir, 0.44, 0.94);
      const eyeSocketDip = Math.exp(-(((v + 0.14) / 0.26) ** 2));
      const cheekPuff = Math.exp(-(((v - 0.34) / 0.26) ** 2));
      const foreheadTuck = Math.exp(-(((v + 0.88) / 0.45) ** 2));
      const contourDelta =
        farWeight *
        absSin *
        rx *
        (-0.032 * eyeSocketDip + 0.035 * cheekPuff - 0.06 * foreheadTuck);

      // Tuck hidden upper bald trailing forehead cleanly under the front hair dome
      const nearUpperTuck = turnDir * ramp(-uRaw * turnDir, 0.25, 0.9) * (1 - ramp(v, -0.95, -0.3)) * absSin * rx * 0.1;

      // Subtle chin tip shift along the 3/4 centerline
      const chinWeight = ramp(v, 0.55, 0.95) * Math.exp(-((uRaw / 0.52) ** 2));
      const chinShift = turnDir * chinWeight * absSin * rx * 0.06;

      nx += (turnDir * contourDelta + nearUpperTuck + chinShift) * top;

      const r2 = Math.min(0.95, uRaw * uRaw * 0.48 + v * v * 0.42);
      const zSurf = Math.sqrt(1 - r2);
      const ny =
        headCenter.y +
        dy * (1 - (1 - Math.cos(ph)) * 0.14 * top) -
        (0.3 * ry * zSurf * Math.sin(ph) - 0.012 * ry * farWeight * absSin * eyeSocketDip) * top;

      return [nx, ny];
    })
  );

  // 6. Inner Facial Plane (Eyes, Brows, Mouth):
  // Gentle 1.55*rx anatomical curvature so eyes & mouth stay crisp, cute, and distortion-free at ±45°!
  indices.depthFace = warps.length;
  warps.push(
    makeWarp('WarpDepthFace', indices.headRoll, 26, 30, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const top = 1 - ramp(y, neckY - 0.05 * ry, neckY + 0.85 * ry);
      const dx = x - headCenter.x;
      const dy = y - headCenter.y;
      const faceCurveR = rx * 1.55;
      const u = dx / faceCurveR;

      const { uOut, zOut } = projectSphericalU(u, th * 0.62, 1.46);
      const nx = headCenter.x + (dx * (1 - top) + uOut * faceCurveR * top);

      const pitchDrop = -0.34 * ry * zOut * Math.sin(ph) + 0.035 * ry * uOut * sinT * Math.sin(ph);
      const isNear = dx * sinT < 0;
      const vertPersp = 1 + (isNear ? 0.02 : -0.02) * Math.abs(sinT) * Math.min(1, Math.abs(dx / rx));
      const ny = headCenter.y + dy * (1 - (1 - Math.cos(ph) * vertPersp) * top) + pitchDrop * top;
      return [nx, ny];
    })
  );

  // 7. Dedicated 3D Nose Proxy (matches gentle 1.55*rx facial curvature + subtle forward nose protrusion!)
  if (layers.some((l) => subpartKindOf(l) === 'nose_l' || subpartKindOf(l) === 'nose_r')) {
    indices.nose3d = warps.length;
    warps.push(
      makeWarp('WarpNose3D', indices.headRoll, 12, 12, yawPitchAxes, (x, y, ax, ay) => {
        const th = effYawRad(ax) * HEAD_YAW_GAIN;
        const ph = effPitchRad(ay);
        const sinT = Math.sin(th);
        const cosT = Math.cos(th);
        const dx = x - headCenter.x;
        const dy = y - headCenter.y;
        const faceCurveR = rx * 1.55;
        const { uOut } = projectSphericalU(0, th * 0.68, 1.46);
        const nx = headCenter.x + uOut * faceCurveR + dx * (0.8 + 0.2 * cosT);
        const ny = headCenter.y + dy - 0.36 * ry * Math.sin(ph) + 0.015 * ry * Math.abs(sinT);
        return [nx, ny];
      })
    );
  }

  // 8. Front Hair (Concentric Hair Shell + Commercial 3D Thickness Extrusion Shell!):
  // Matched to the gentler 1.50*rx anatomical head curvature so bangs, shadow, and eyes glide in lockstep!
  const makeFrontHairShell = (id: string, shellScale: number, yawMult: number) =>
    makeWarp(id, indices.headRoll, 28, 32, yawPitchAxes, (x, y, ax, ay) => {
      const th = effYawRad(ax) * HEAD_YAW_GAIN;
      const ph = effPitchRad(ay);
      const sinT = Math.sin(th);
      const absSin = Math.abs(sinT);
      const turnDir = sinT >= 0 ? 1 : -1;
      const top = 1 - ramp(y, neckY + 0.3 * ry, neckY + 2.3 * ry);
      const dx = x - headCenter.x;
      const dy = y - headCenter.y;
      const uRaw = dx / (rx * 1.1);
      const v = dy / (ry * 1.18);
      const curveR = rx * 1.5 * shellScale;

      const { uOut, zOut } = projectSphericalU(dx / curveR, th * yawMult, 1.46);
      const projDx = uOut * curveR;

      // Pin the outer trailing hairline rim to the unified spherical dome so front_hair + back_hair stay ONE solid skull!
      const trailingRim = ramp(-uRaw * turnDir, 0.2, 0.92);
      const upperDome = 1 - ramp(v, -0.05, 0.72);
      const rimPin = trailingRim * upperDome * 0.78;
      const blendedDx = projDx * (1 - rimPin) + dx * rimPin;

      // Keep the far hanging side-lock hugging the sculpted far cheek smoothly without kinking or floating
      const farCheekLock = ramp(uRaw * turnDir, 0.42, 0.95) * ramp(v, -0.05, 0.55);
      const cheekHug = -turnDir * farCheekLock * absSin * rx * 0.08;

      const nx = headCenter.x + (dx * (1 - top) + blendedDx * top) + cheekHug * top;
      const ny =
        headCenter.y +
        dy * (1 - (1 - Math.cos(ph)) * 0.16 * top) -
        0.36 * ry * Math.max(0.2, zOut) * Math.sin(ph) * top;
      return [nx, ny];
    });

  if (layers.some((l) => subpartKindOf(l) === 'hair_thickness')) {
    indices.frontThickness = warps.length;
    warps.push(makeFrontHairShell('WarpFrontThickness', 0.97, 0.58));
  }
  indices.depthFront = warps.length;
  warps.push(makeFrontHairShell('WarpDepthFront', 1.02, 0.67));

  // 9. Floating Crown Halo: Orbits smoothly right above the unified 3D head center!
  if (layers.some((l) => subpartKindOf(l) === 'halo')) {
    indices.halo = warps.length;
    warps.push(
      makeWarp('WarpHalo', indices.headRoll, 12, 12, yawPitchAxes, (x, y, ax, ay) => {
        const th = effYawRad(ax) * HEAD_YAW_GAIN;
        const ph = effPitchRad(ay);
        const sinT = Math.sin(th);
        const cosT = Math.cos(th);
        const haloX = headCenter.x + 0.14 * rx;
        const haloY = headCenter.y - 2.12 * ry;
        const lx = x - haloX;
        const ly = y - haloY;
        const horizScale = 0.58 + 0.42 * cosT;
        const nx = haloX + 0.16 * rx * sinT + lx * horizScale;
        const ny = haloY + ly * (0.94 + 0.06 * cosT) - 0.18 * ry * Math.sin(ph) + lx * sinT * 0.05;
        return [nx, ny];
      })
    );
  }

  // Optional external ±60° side-view warps (only active when caller explicitly provides left/right view art)
  const makeSideWarp = (id: string, targetSign: -1 | 1, zScale: number, pitchScale: number) =>
    makeWarp(id, indices.headRoll, 20, 26, yawPitchAxes, (x, y, ax, ay) => {
      const targetDeg = targetSign * 60;
      const clampedAx = targetSign < 0 ? Math.min(-28, Math.max(-60, ax)) : Math.max(28, Math.min(60, ax));
      const deltaRad = (((clampedAx - targetDeg) * 0.68) * Math.PI) / 180;
      const ph = effPitchRad(ay);
      const sinD = Math.sin(deltaRad);
      const cosD = Math.cos(deltaRad);
      const top = 1 - ramp(y, neckY + 0.15 * ry, neckY + 1.5 * ry);
      const dx = x - headCenter.x;
      const dy = y - headCenter.y;
      const u = Math.max(-1.2, Math.min(1.2, dx / (rx * 1.2)));
      const zS = Math.sqrt(Math.max(0.18, 1 - Math.min(0.82, u * u * 0.48)));
      const nx = headCenter.x + dx * (1 - (1 - cosD) * 0.14 * top) + zScale * rx * zS * sinD * top;
      const ny = headCenter.y + dy * (1 - (1 - Math.cos(ph)) * 0.15 * top) + pitchScale * ry * zS * Math.sin(ph) * top;
      return [nx, ny];
    });

  if (hasLeftView) {
    indices.sideLeftBack = warps.length;
    warps.push(makeSideWarp('WarpSideLeftBack', -1, -0.34, 0.22));
    indices.sideLeftFace = warps.length;
    warps.push(makeSideWarp('WarpSideLeftFace', -1, 0.52, -0.3));
    indices.sideLeftFront = warps.length;
    warps.push(makeSideWarp('WarpSideLeftFront', -1, 0.64, -0.38));
  }
  if (hasRightView) {
    indices.sideRightBack = warps.length;
    warps.push(makeSideWarp('WarpSideRightBack', 1, -0.34, 0.22));
    indices.sideRightFace = warps.length;
    warps.push(makeSideWarp('WarpSideRightFace', 1, 0.52, -0.3));
    indices.sideRightFront = warps.length;
    warps.push(makeSideWarp('WarpSideRightFront', 1, 0.64, -0.38));
  }

  return { warps, indices };
}

function parentWarpFor(layer: Layer, indices: WarpIndices): number {
  if (!followsHead(layer)) return indices.body;
  const role = layer.part.role;
  if (layer.view === 'left' && indices.sideLeftFace >= 0) {
    if (role === 'back_hair') return indices.sideLeftBack;
    if (role === 'front_hair' || role === 'accessory') return indices.sideLeftFront;
    return indices.sideLeftFace;
  }
  if (layer.view === 'right' && indices.sideRightFace >= 0) {
    if (role === 'back_hair') return indices.sideRightBack;
    if (role === 'front_hair' || role === 'accessory') return indices.sideRightFront;
    return indices.sideRightFace;
  }
  const sub = subpartKindOf(layer);
  if (sub === 'bunny_ear_l' && indices.bunnyEarL >= 0) return indices.bunnyEarL;
  if (sub === 'bunny_ear_r' && indices.bunnyEarR >= 0) return indices.bunnyEarR;
  if (sub === 'bunny_ear_l_depth' && indices.bunnyEarLDepth >= 0) return indices.bunnyEarLDepth;
  if (sub === 'bunny_ear_r_depth' && indices.bunnyEarRDepth >= 0) return indices.bunnyEarRDepth;
  if (sub === 'human_ear_l' && indices.humanEarL >= 0) return indices.humanEarL;
  if (sub === 'human_ear_r' && indices.humanEarR >= 0) return indices.humanEarR;
  if ((sub === 'nose_l' || sub === 'nose_r') && indices.nose3d >= 0) return indices.nose3d;
  if (sub === 'hair_cast_shadow') return indices.depthFace;
  if (sub === 'hair_thickness' && indices.frontThickness >= 0) return indices.frontThickness;
  if (sub === 'halo' && indices.halo >= 0) return indices.halo;
  if (role === 'back_hair') return indices.depthBack;
  if (role === 'twin_tail_l' && indices.twinTailL >= 0) return indices.twinTailL;
  if (role === 'twin_tail_r' && indices.twinTailR >= 0) return indices.twinTailR;
  if (role === 'head_base') return indices.depthHead;
  if (role === 'front_hair' || role === 'accessory') return indices.depthFront;
  return indices.depthFace;
}

export function buildRuntimeRig(
  width: number,
  height: number,
  lm: AvatarLandmarks,
  tiles: Tile[],
  size: number,
  options: RigBuildOptions = {}
): RuntimeRig {
  const layers = tiles.map((tile) => tile.layer);
  const hasLeftView = layers.some((l) => l.view === 'left');
  const hasRightView = layers.some((l) => l.view === 'right');
  const hasSideViews = hasLeftView || hasRightView;

  const maxYawDeg = options.maxYawDeg ?? (hasSideViews ? 60 : 45);
  // Dense evenly-spaced 15° keyforms for silky continuous 3D turning (45° = 7 keys, 60° = 9 keys)
  const angleXKeys = hasSideViews
    ? [-60, -39, -35, -31, 0, 31, 35, 39, 60]
    : maxYawDeg >= 55
      ? [-maxYawDeg, -Math.round(maxYawDeg * 0.75), -Math.round(maxYawDeg * 0.5), -Math.round(maxYawDeg * 0.25), 0, Math.round(maxYawDeg * 0.25), Math.round(maxYawDeg * 0.5), Math.round(maxYawDeg * 0.75), maxYawDeg]
      : maxYawDeg >= 40
        ? [-maxYawDeg, -Math.round(maxYawDeg * 0.667), -Math.round(maxYawDeg * 0.333), 0, Math.round(maxYawDeg * 0.333), Math.round(maxYawDeg * 0.667), maxYawDeg]
        : [-maxYawDeg, 0, maxYawDeg];

  const angleX = makeParam('AngleX', angleXKeys);
  const angleY = makeParam('AngleY', [-30, 0, 30]);
  const angleZ = makeParam('AngleZ', [-30, 0, 30]);
  const head = [angleX, angleY, angleZ];
  const torso = ['X', 'Y', 'Z'].map((axis) => makeParam(`BodyAngle${axis}`, [-10, 0, 10]));
  const breath = makeParam('Breath', [0, 1]);
  const blinkKeys = [0, 0.1, 0.22, 0.55, 1];
  const blink = { L: makeParam('EyeLOpen', blinkKeys, 1), R: makeParam('EyeROpen', blinkKeys, 1) };
  const gaze = [makeParam('EyeBallX'), makeParam('EyeBallY')];
  const brows = { L: makeParam('BrowLY'), R: makeParam('BrowRY') };
  const mouth = [makeParam('MouthOpenY', [0, 0.055, 0.15, 0.48, 1]), makeParam('MouthForm')];
  const front = makeParam('HairFront');
  const sideHair = makeParam('HairSide');
  const back = makeParam('HairBack');
  const order = [...head, blink.L, blink.R, ...gaze, brows.L, brows.R, ...mouth, ...torso, breath, front, sideHair, back];

  const headBaseIndex = layers.findIndex((l) => (l.view ?? 'front') === 'front' && l.part.role === 'head_base');
  const backHairIndices = layers
    .map((l, idx) => (l.part.role === 'back_hair' && !l.detached ? 100 + idx : -1))
    .filter((v) => v >= 0);
  const minBackOrder = backHairIndices.length > 0 ? Math.min(...backHairIndices) : 100;

  const viewOpacity = (layer: Layer, ax: number): number => {
    if (!hasSideViews) return 1;
    const view = layer.view ?? 'front';
    if (view === 'left') return Math.sqrt(1 - ramp(ax, -39, -31));
    if (view === 'right') return Math.sqrt(ramp(ax, 31, 39));
    if (!isHeadSwitchableFrontLayer(layer)) return 1;
    let t = 1;
    if (hasLeftView) t *= ramp(ax, -39, -31);
    if (hasRightView) t *= 1 - ramp(ax, 31, 39);
    return Math.sqrt(t);
  };

  const bindingFor = (layer: Layer, meshIndex: number): Binding => {
    const { part, side, left, top, right, bottom } = layer;
    const view = layer.view ?? 'front';
    const isSide = view === 'left' || view === 'right';
    const needsViewFade = hasSideViews && (isSide || isHeadSwitchableFrontLayer(layer));
    const role = part.role;
    const sub = subpartKindOf(layer);
    const cx = (left + right) / 2;
    const cy = (top + bottom) / 2;
    const w = right - left;
    const h = bottom - top;
    const rx = width * lm.faceRadius.rx;
    const ry = height * lm.faceRadius.ry;
    const baseDrawOrder = 100 + meshIndex;

    const wrapViewFade = (inner: Binding): Binding => {
      if (!needsViewFade) return inner;
      if (inner.axes.includes(angleX)) return inner;
      return {
        axes: [angleX, ...inner.axes],
        mask: inner.mask,
        move: (x, y, _ax, ...rest) => inner.move(x, y, ...rest),
        opacity: (ax, ...rest) => viewOpacity(layer, ax) * (inner.opacity ? inner.opacity(...rest) : 1),
        drawOrder: inner.drawOrder ? (_ax, ...rest) => inner.drawOrder!(...rest) : undefined,
      };
    };

    if (layer.detached) {
      return {
        axes: [breath],
        move: (x, y, amount) => [
          x,
          y - h * 0.09 * amount * ramp(Math.abs(x - width * lm.headCenter.x), rx, rx * 3),
        ],
      };
    }

    // Independent 3D Crown Animal Ears (front face + extruded thickness back-wall)
    if (sub === 'bunny_ear_l' || sub === 'bunny_ear_r' || sub === 'bunny_ear_l_depth' || sub === 'bunny_ear_r_depth') {
      const isLeft = sub === 'bunny_ear_l' || sub === 'bunny_ear_l_depth';
      const isDepth = sub === 'bunny_ear_l_depth' || sub === 'bunny_ear_r_depth';
      return {
        axes: [angleX, back],
        move: (x, y, _ax, swing) => {
          const tipWeight = 1 - ramp(y, top, bottom);
          return [x + swing * 0.08 * rx * tipWeight, y + swing * (x - cx) * 0.045 * tipWeight];
        },
        opacity: isDepth ? (ax) => ramp(Math.abs(ax), 4, 24) * 0.92 : undefined,
        drawOrder: (ax) => {
          const isFar = (isLeft && ax < -15) || (!isLeft && ax > 15);
          const isNear = (isLeft && ax > 15) || (!isLeft && ax < -15);
          const depthOffset = isDepth ? -1 : 0;
          if (isFar) return Math.max(20, minBackOrder - 6 + depthOffset);
          if (isNear) return minBackOrder + 2 + depthOffset;
          return baseDrawOrder;
        },
      };
    }

    // Commercial Live2D forehead/cheek bangs cast shadow (sits on face sphere, clipped to head_base!)
    if (sub === 'hair_cast_shadow') {
      return {
        axes: [front],
        mask: headBaseIndex >= 0 ? headBaseIndex : -1,
        move: (x, y, swing) => {
          const ends = ramp(y, lm.headCenter.y * height - ry, lm.headPivot.y * height + ry);
          return [x + swing * rx * 0.055 * ends, y];
        },
      };
    }

    // Commercial Live2D front-hair 3D strand thickness rim (emerges smoothly as head turns!)
    if (sub === 'hair_thickness') {
      return {
        axes: [angleX, front],
        opacity: (ax) => ramp(Math.abs(ax), 6, 28) * 0.74,
        move: (x, y, _ax, swing) => {
          const ends = ramp(y, lm.headCenter.y * height - ry, lm.headPivot.y * height + ry);
          const tuft = 1 - ramp(y, top, top + h * 0.25);
          return [x + swing * rx * (0.11 * ends + 0.035 * tuft), y - swing * (x - cx) * 0.009 * ends];
        },
      };
    }

    // Independent 3D Human Ears: far ear fades cleanly behind head_base at high turn angles
    if (sub === 'human_ear_l' || sub === 'human_ear_r') {
      const isLeft = sub === 'human_ear_l';
      return {
        axes: [angleX],
        move: (x, y) => [x, y],
        opacity: (ax) => {
          if (isLeft) return 1 - ramp(-ax, 25, 48);
          return 1 - ramp(ax, 25, 48);
        },
        drawOrder: (ax) => {
          const isNear = (isLeft && ax > 18) || (!isLeft && ax < -18);
          if (isNear && headBaseIndex >= 0) return 100 + headBaseIndex + 1;
          return baseDrawOrder;
        },
      };
    }

    // Color-matched emerging 3D 3/4 anime nose contour
    if (sub === 'nose_l' || sub === 'nose_r') {
      const isLeft = sub === 'nose_l';
      return {
        axes: [angleX],
        move: (x, y) => [x, y],
        opacity: (ax) => (isLeft ? ramp(-ax, 14, 42) : ramp(ax, 14, 42)),
        mask: headBaseIndex >= 0 ? headBaseIndex : -1,
      };
    }

    // Side-view combined eye_closed (only for legacy multi-view mode)
    if (isSide && role === 'eye_closed') {
      const eyeParam = view === 'left' ? blink.L : blink.R;
      return wrapViewFade({
        axes: [eyeParam],
        move: (x, y, open) => [x, y - 0.34 * h * open],
        opacity: (open) => 1 - ramp(open, 0.1, 0.22),
      });
    }

    if (isSide && (role === 'eye_l' || role === 'eye_r')) {
      const eyeParam = view === 'left' ? blink.L : blink.R;
      const closed = layers.find((item) => item.view === view && item.part.role === 'eye_closed');
      const lid = closed ? (closed.top + closed.bottom) / 2 : cy + 0.18 * h;
      return wrapViewFade({
        axes: [eyeParam, ...gaze],
        opacity: (open) => (closed ? ramp(open, 0.1, 0.22) : 1),
        move: (x, y, open, gx = 0, gy = 0) => {
          const weight = 0.72 * Math.exp(-(((y - cy) / (0.42 * h)) ** 4));
          x += w * 0.055 * gx * weight;
          y -= h * 0.065 * gy * weight;
          return [x, lid + (y - lid) * (0.06 + 0.94 * open)];
        },
      });
    }

    if (role === 'eye_closed' && side) {
      return wrapViewFade({
        axes: [blink[side]],
        mask: !hasSideViews && maxYawDeg >= 45 && headBaseIndex >= 0 ? headBaseIndex : -1,
        move: (x, y, open) => [x, y - 0.38 * h * open],
        opacity: (open) => 1 - ramp(open, 0.1, 0.22),
      });
    }

    if (role === 'eye_l' || role === 'eye_r' || role === 'eye_l_pupil' || role === 'eye_r_pupil') {
      const eye = role.startsWith('eye_l') ? 'R' : 'L';
      const sclera = eye === 'R' ? 'eye_l' : 'eye_r';
      const pupil = role.endsWith('_pupil');
      const scleraMask = pupil ? layers.findIndex((item) => (item.view ?? 'front') === view && item.part.role === sclera) : -1;
      const mask = pupil
        ? scleraMask
        : !hasSideViews && maxYawDeg >= 45 && headBaseIndex >= 0
          ? headBaseIndex
          : -1;
      const separate = layers.some((item) => (item.view ?? 'front') === view && item.part.role === `${sclera}_pupil`);
      const closed = layers.find((item) => (item.view ?? 'front') === view && item.part.role === 'eye_closed' && item.side === eye);
      const lid = closed ? (closed.top + closed.bottom) / 2 : cy + 0.21 * h;
      const iris = cx + (eye === 'R' ? 1 : -1) * 0.105 * w;
      return wrapViewFade({
        axes: pupil || !separate ? [blink[eye], ...gaze] : [blink[eye]],
        mask,
        opacity: (open) => (closed || pupil ? ramp(open, 0.1, 0.22) : 1),
        move: (x, y, open, gx = 0, gy = 0) => {
          const falloff = ((x - iris) / (0.27 * w)) ** 4 + ((y - cy - h * 0.07) / (0.31 * h)) ** 4;
          const weight = pupil ? 1 : Math.exp(-falloff);
          x += w * (pupil ? 0.18 : 0.075) * gx * weight;
          y -= h * (pupil ? 0.14 : 0.07) * gy * weight;
          return [x, lid + (y - lid) * (0.06 + 0.94 * open)];
        },
      });
    }

    if (role === 'eyebrows' && side) {
      const sign = side === 'R' ? -1 : 1;
      return wrapViewFade({
        axes: [brows[side]],
        move: (x, y, lift) => [x, y - lift * (ry * 0.075 - (x - cx) * sign * 0.085)],
      });
    }

    if (role === 'mouth_open' || role === 'mouth') {
      const openLayer = role === 'mouth_open';
      const pair = layers.some(
        (item) => (item.view ?? 'front') === view && item.part.role === (openLayer ? 'mouth' : 'mouth_open')
      );
      return wrapViewFade({
        axes: mouth,
        mask: !hasSideViews && maxYawDeg >= 45 && headBaseIndex >= 0 ? headBaseIndex : -1,
        opacity: (open) => {
          if (!pair) return 1;
          const mix = ramp(open, 0.055, 0.15);
          return openLayer ? mix : 1 - mix;
        },
        move: (x, y, open, smile) => {
          const edge = Math.min(1, ((x - cx) / Math.max(1, w / 2)) ** 2);
          if (openLayer) {
            return [
              cx + (x - cx) * (0.65 + 0.35 * open + 0.21 * smile),
              cy - 0.1 * h * (1 - open) + (y - cy) * (0.06 + 0.94 * open) - 0.11 * h * smile * edge,
            ];
          }
          const stretch = pair ? 1 : 1 + 1.2 * open;
          return [
            cx + (x - cx) * (1 + 0.37 * smile),
            cy + (y - cy) * stretch + w * smile * (0.065 - 0.33 * edge) + 0.1 * h * open,
          ];
        },
      });
    }

    if (role === 'front_hair' || role === 'accessory') {
      return wrapViewFade({
        axes: [front],
        move: (x, y, swing) => {
          const ends = ramp(y, lm.headCenter.y * height - ry, lm.headPivot.y * height + ry);
          const tuft = 1 - ramp(y, top, top + h * 0.25);
          return [x + swing * rx * (0.11 * ends + 0.035 * tuft), y - swing * (x - cx) * 0.009 * ends];
        },
      });
    }

    if (role === 'back_hair') {
      return wrapViewFade({
        axes: [back],
        move: (x, y, swing) => {
          const ends = ramp(y, lm.headCenter.y * height - ry * 0.3, bottom);
          const ears = 1 - ramp(y, top + h * 0.08, top + h * 0.44);
          return [x + swing * (0.08 * rx * ears + 0.065 * h * ends), y + swing * (x - cx) * 0.055 * ears];
        },
      });
    }

    if (role === 'twin_tail_l' || role === 'twin_tail_r' || role === 'skirt_front' || role === 'skirt_back') {
      const skirt = role.startsWith('skirt');
      const isLeftTwin = role === 'twin_tail_l';
      const isRightTwin = role === 'twin_tail_r';
      if ((isLeftTwin || isRightTwin) && maxYawDeg >= 45) {
        return {
          axes: [angleX, sideHair],
          move: (x, y, _ax, swing) => {
            const pivot = (part.pivot?.y ?? 0) * height;
            const weight = ramp(y, pivot > top && pivot < bottom ? pivot : top, bottom);
            return [x + h * 0.08 * swing * weight, y + (x - cx) * 0.034 * swing * weight];
          },
          drawOrder: (ax) => {
            const farBehind = (isLeftTwin && ax <= -25) || (isRightTwin && ax >= 25);
            if (farBehind) return Math.max(20, minBackOrder - 8);
            return baseDrawOrder;
          },
        };
      }
      return {
        axes: [skirt ? back : sideHair],
        move: (x, y, swing) => {
          const pivot = (part.pivot?.y ?? 0) * height;
          const weight = ramp(y, pivot > top && pivot < bottom ? pivot : top, bottom);
          return [x + h * 0.08 * swing * weight, y + (x - cx) * 0.034 * swing * weight];
        },
      };
    }

    return wrapViewFade({ axes: [], move: (x, y) => [x, y] });
  };

  const { warps, indices: warpIndices } = buildWarps(
    width,
    height,
    lm,
    layers,
    hasLeftView,
    hasRightView,
    { angleX, angleY, angleZ, torso, breath }
  );

  const meshes: ArtMesh[] = tiles.map(({ layer, page, x, y, width: tw, height: th }, index) => {
    const { part, left, top, right, bottom } = layer;
    const binding = bindingFor(layer, index);
    for (let k = 1; k < binding.axes.length; k++) {
      if (order.indexOf(binding.axes[k - 1]) >= order.indexOf(binding.axes[k])) {
        throw new Error(`Invalid parameter binding order on mesh ${part.role}`);
      }
    }
    const poses = combinations(binding.axes);
    const detail = part.role.startsWith('eye') || part.role.startsWith('mouth') || part.role === 'head_base';
    const compactDetail = detail && poses.length > 60;
    const step = compactDetail
      ? Math.max(1, (right - left) / 10)
      : detail
        ? Math.max(1, (right - left) / 22)
        : Math.max(width, height) / 110;
    const columns = Math.max(4, Math.min(compactDetail ? 12 : 56, Math.ceil((right - left) / step)));
    const rows = Math.max(3, Math.min(compactDetail ? 10 : 72, Math.ceil((bottom - top) / step)));
    const indices: number[] = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const a = row * (columns + 1) + col;
        const b = a + columns + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    const uv = grid(columns, rows, (u, v) => [(x + tw * u) / size, (y + th * v) / size]);
    const frames = poses.map((values) =>
      grid(columns, rows, (u, v) => {
        const px = left + (right - left) * u;
        const py = top + (bottom - top) * v;
        const [xx, yy] = binding.move(px, py, ...values);
        return [xx / width, yy / height];
      })
    );
    const opacity = poses.map((values) => (binding.opacity?.(...values) ?? 1) * Math.min(1, part.opacity ?? 1));
    const drawOrder = binding.drawOrder ? poses.map((values) => binding.drawOrder!(...values)) : undefined;
    const viewTag = layer.view && layer.view !== 'front' ? `_${layer.view}` : '';
    const subTag = subpartKindOf(layer) ? `_${subpartKindOf(layer)}` : '';
    const label = layer.detached ? 'back_ornament' : part.role;
    const id = `${index}_${label}${layer.side ?? ''}${subTag}${viewTag}`;
    return {
      id,
      parent: parentWarpFor(layer, warpIndices),
      axes: binding.axes,
      frames,
      opacity,
      drawOrder,
      indices,
      uv,
      texture: page,
      mask: binding.mask ?? -1,
    };
  });

  const used = new Set([...warps, ...meshes].flatMap((item) => item.axes));
  return { width, height, warps, meshes, parameters: order.filter((param) => used.has(param)) };
}
