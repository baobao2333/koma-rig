import type { AvatarLandmarks } from '../../types/rig';
import type { Layer, Tile } from './atlas';
import type { ArtMesh, Parameter, RuntimeRig, Warp } from './moc3';

const parameter = (name: string, keys = [-1, 0, 1], initial = 0): Parameter => ({
  id: `Param${name}`, keys, initial,
});
const head = ['X', 'Y', 'Z'].map((axis) => parameter(`Angle${axis}`, [-30, 0, 30]));
const torso = ['X', 'Y', 'Z'].map((axis) => parameter(`BodyAngle${axis}`, [-10, 0, 10]));
const breath = parameter('Breath', [0, 1]);
const blinkKeys = [0, 0.1, 0.22, 0.55, 1];
const blink = { L: parameter('EyeLOpen', blinkKeys, 1), R: parameter('EyeROpen', blinkKeys, 1) };
const gaze = [parameter('EyeBallX'), parameter('EyeBallY')];
const brows = { L: parameter('BrowLY'), R: parameter('BrowRY') };
const mouth = [parameter('MouthOpenY', [0, 0.055, 0.15, 0.48, 1]), parameter('MouthForm')];
const front = parameter('HairFront');
const sideHair = parameter('HairSide');
const back = parameter('HairBack');
const order = [...head, blink.L, blink.R, ...gaze, brows.L, brows.R, ...mouth, ...torso, breath, front, sideHair, back];

type Point = [number, number];
type Transform = (x: number, y: number, ...values: number[]) => Point;
interface Binding {
  axes: Parameter[];
  move: Transform;
  opacity?: (...values: number[]) => number;
  mask?: number;
}

function ramp(x: number, start: number, end: number) {
  if (end <= start) return x >= end ? 1 : 0;
  const t = Math.max(0, Math.min(1, (x - start) / (end - start)));
  return t * t * (3 - 2 * t);
}

// The first parameter varies fastest. All bindings follow the model's parameter order.
function combinations(axes: Parameter[]) {
  return axes.reduce<number[][]>((rows, axis) =>
    axis.keys.flatMap((key) => rows.map((row) => [...row, key])), [[]]);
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

function buildWarps(width: number, height: number, lm: AvatarLandmarks, hasHead: boolean) {
  const aspect = width / height;
  const scale = 2 / Math.max(width, height);
  const { headPivot, headCenter, faceRadius, bustCenter } = lm;
  const rx = Math.max(0.015, faceRadius.rx);
  const ry = Math.max(0.015, faceRadius.ry);
  const bodyWarp = makeWarp('WarpBody', -1, 12, 26, [...torso, breath], (x, y, ax, ay, az, inhale) => {
    const upper = 1 - ramp(y, bustCenter.y, Math.max(bustCenter.y + 0.16, 0.86));
    const chest = Math.exp(-(((y - bustCenter.y) / Math.max(0.08, bustCenter.h)) ** 2));
    const dx = x - headPivot.x;
    const lean = Math.max(0, Math.max(0.6, bustCenter.y + 0.1) - y) * 0.0043 * az / aspect;
    x += upper * (lean + ax * 0.0013 - Math.abs(ax) * dx * 0.0025) + dx * chest * 0.013 * inhale;
    y += upper * (dx * aspect * 0.0042 * az - 0.0004 * ay) - (0.0016 * upper + 0.0021 * chest) * inhale;
    // With canvas flags zero, Core converts the file's downward Y to render-space upward Y.
    return [(x - 0.5) * width * scale, (y - 0.5) * height * scale];
  });
  if (!hasHead) return [bodyWarp];

  // Child vertices use normalized parent-grid coordinates. Taper roll below the
  // neck so long side hair follows the head at the roots and hangs at the ends.
  const headWarp = makeWarp('WarpHead', 0, 28, 42, head, (x, y, ax, ay, az) => {
    const pivot = headPivot.y - ry * 0.2;
    const dx = x - headCenter.x;
    const face = Math.exp(-(((y - headCenter.y) / (1.5 * ry)) ** 4));
    const depth = Math.exp(-((dx / (1.14 * rx)) ** 2)) * face;
    const top = 1 - ramp(y, pivot - 0.15 * ry, pivot + ry);
    const tail = ramp(y, pivot, pivot + 3.6 * ry);
    const yaw = ax / 30;
    const pitch = ay / 30;
    const tx = x - headPivot.x - dx * 0.05 * Math.abs(yaw) * top + yaw * rx * (0.048 * top + 0.134 * depth);
    const ty = y - pivot - pitch * ry * (0.065 * top + 0.05 * depth);
    const angle = az * Math.PI / 400 * (1 - tail * 0.91);
    return [
      headPivot.x + tx * Math.cos(angle) - Math.min(ty, 0.4 * ry) * Math.sin(angle) / aspect,
      pivot + ty * Math.cos(angle) + tx * Math.sin(angle) * aspect,
    ];
  });
  return [bodyWarp, headWarp];
}

function followsHead({ part, detached }: Layer) {
  if (detached || ['body', 'skirt_front', 'skirt_back'].includes(part.role)) return false;
  return (part.followHead ?? 1) > 0;
}

function bindingFor(layer: Layer, layers: Layer[], lm: AvatarLandmarks, width: number, height: number): Binding {
  const { part, side, left, top, right, bottom } = layer;
  const role = part.role;
  const cx = (left + right) / 2;
  const cy = (top + bottom) / 2;
  const w = right - left, h = bottom - top;
  const rx = width * lm.faceRadius.rx, ry = height * lm.faceRadius.ry;
  if (layer.detached) {
    return {
      axes: [breath],
      move: (x, y, amount) => [x, y - h * 0.09 * amount * ramp(Math.abs(x - width * lm.headCenter.x), rx, rx * 3)],
    };
  }
  if (role === 'eye_closed' && side) {
    return {
      axes: [blink[side]],
      move: (x, y, open) => [x, y - 0.38 * h * open],
      opacity: (open) => 1 - ramp(open, 0.1, 0.22),
    };
  }
  if (role === 'eye_l' || role === 'eye_r' || role === 'eye_l_pupil' || role === 'eye_r_pupil') {
    const eye = role.startsWith('eye_l') ? 'R' : 'L';
    const sclera = eye === 'R' ? 'eye_l' : 'eye_r';
    const pupil = role.endsWith('_pupil');
    const mask = pupil ? layers.findIndex((item) => item.part.role === sclera) : -1;
    const separate = layers.some((item) => item.part.role === `${sclera}_pupil`);
    const closed = layers.find((item) => item.part.role === 'eye_closed' && item.side === eye);
    const lid = closed ? (closed.top + closed.bottom) / 2 : cy + 0.21 * h;
    const iris = cx + (eye === 'R' ? 1 : -1) * 0.105 * w;
    return {
      axes: pupil || !separate ? [blink[eye], ...gaze] : [blink[eye]],
      mask,
      opacity: (open) => closed || pupil ? ramp(open, 0.1, 0.22) : 1,
      move: (x, y, open, gx = 0, gy = 0) => {
        const falloff = ((x - iris) / (0.27 * w)) ** 4 + ((y - cy - h * 0.07) / (0.31 * h)) ** 4;
        const weight = pupil ? 1 : Math.exp(-falloff);
        x += w * (pupil ? 0.18 : 0.075) * gx * weight;
        y -= h * (pupil ? 0.14 : 0.07) * gy * weight;
        return [x, lid + (y - lid) * (0.06 + 0.94 * open)];
      },
    };
  }
  if (role === 'eyebrows' && side) {
    const sign = side === 'R' ? -1 : 1;
    return { axes: [brows[side]], move: (x, y, lift) => [x, y - lift * (ry * 0.075 - (x - cx) * sign * 0.085)] };
  }
  if (role === 'mouth_open' || role === 'mouth') {
    const openLayer = role === 'mouth_open';
    const pair = layers.some((item) => item.part.role === (openLayer ? 'mouth' : 'mouth_open'));
    return {
      axes: mouth,
      opacity: (open) => {
        if (!pair) return 1;
        const mix = ramp(open, 0.055, 0.15);
        return openLayer ? mix : 1 - mix;
      },
      move: (x, y, open, smile) => {
        const edge = Math.min(1, ((x - cx) / (w / 2)) ** 2);
        if (openLayer) {
          return [cx + (x - cx) * (0.65 + 0.35 * open + 0.21 * smile),
            cy - 0.1 * h * (1 - open) + (y - cy) * (0.06 + 0.94 * open) - 0.11 * h * smile * edge];
        }
        const stretch = pair ? 1 : 1 + 1.2 * open;
        return [cx + (x - cx) * (1 + 0.37 * smile),
          cy + (y - cy) * stretch + w * smile * (0.065 - 0.33 * edge) + 0.1 * h * open];
      },
    };
  }
  if (role === 'front_hair' || role === 'accessory') {
    return { axes: [front], move: (x, y, swing) => {
      const ends = ramp(y, lm.headCenter.y * height - ry, lm.headPivot.y * height + ry);
      const tuft = 1 - ramp(y, top, top + h * 0.25);
      return [x + swing * rx * (0.11 * ends + 0.035 * tuft), y - swing * (x - cx) * 0.009 * ends];
    } };
  }
  if (role === 'back_hair') {
    return { axes: [back], move: (x, y, swing) => {
      const ends = ramp(y, lm.headCenter.y * height - ry * 0.3, bottom);
      const ears = 1 - ramp(y, top + h * 0.08, top + h * 0.44);
      return [x + swing * (0.08 * rx * ears + 0.065 * h * ends), y + swing * (x - cx) * 0.055 * ears];
    } };
  }
  if (role === 'twin_tail_l' || role === 'twin_tail_r' || role === 'skirt_front' || role === 'skirt_back') {
    const skirt = role.startsWith('skirt');
    return { axes: [skirt ? back : sideHair], move: (x, y, swing) => {
      const pivot = (part.pivot?.y ?? 0) * height;
      const weight = ramp(y, pivot > top && pivot < bottom ? pivot : top, bottom);
      return [x + h * 0.08 * swing * weight, y + (x - cx) * 0.034 * swing * weight];
    } };
  }
  return { axes: [], move: (x, y) => [x, y] };
}

export function buildRuntimeRig(width: number, height: number, lm: AvatarLandmarks, tiles: Tile[], size: number): RuntimeRig {
  const layers = tiles.map((tile) => tile.layer);
  const warps = buildWarps(width, height, lm, layers.some(followsHead));
  const meshes: ArtMesh[] = tiles.map(({ layer, page, x, y, width: tw, height: th }, index) => {
    const { part, left, top, right, bottom } = layer;
    const binding = bindingFor(layer, layers, lm, width, height);
    const poses = combinations(binding.axes);
    const detail = part.role.startsWith('eye') || part.role.startsWith('mouth');
    const step = detail ? Math.max(1, (right - left) / 20) : Math.max(width, height) / 110;
    const columns = Math.max(4, Math.min(56, Math.ceil((right - left) / step)));
    const rows = Math.max(3, Math.min(72, Math.ceil((bottom - top) / step)));
    const indices: number[] = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < columns; col++) {
        const a = row * (columns + 1) + col;
        const b = a + columns + 1;
        indices.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
    const uv = grid(columns, rows, (u, v) => [(x + tw * u) / size, (y + th * v) / size]);
    const frames = poses.map((values) => grid(columns, rows, (u, v) => {
      const px = left + (right - left) * u;
      const py = top + (bottom - top) * v;
      const [xx, yy] = binding.move(px, py, ...values);
      return [xx / width, yy / height];
    }));
    const opacity = poses.map((values) => (binding.opacity?.(...values) ?? 1) * Math.min(1, part.opacity ?? 1));
    const label = layer.detached ? 'back_ornament' : part.role;
    const id = `${index}_${label}${layer.side ?? ''}`;
    return { id, parent: followsHead(layer) ? 1 : 0, axes: binding.axes, frames, opacity, indices, uv,
      texture: page, mask: binding.mask ?? -1 };
  });
  const used = new Set([...warps, ...meshes].flatMap((item) => item.axes));
  return { width, height, warps, meshes, parameters: order.filter((param) => used.has(param)) };
}
