import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import type { AvatarLandmarks, PartRole } from '../src/types/rig.js';
import {
  buildCubismGroupedPsd,
  buildCubismPhysics3Json,
  buildCubismReadmeText,
  buildVTubeStudioTemplateJson,
  sanitizeCubismModelId,
  type CubismPartSource,
} from '../src/utils/cubismBuilder.js';

interface ManifestPart {
  id?: string;
  name?: string;
  role?: PartRole;
  file: string;
  zIndex?: number;
  opacity?: number;
  visible?: boolean;
  physicsWeight?: number;
  followHead?: number;
  pivot?: { x: number; y: number };
}

function resampleRgbaBilinear(
  src: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) return src;
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(srcH - 1, Math.max(0, (y + 0.5) * yRatio - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(srcH - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(srcW - 1, Math.max(0, (x + 0.5) * xRatio - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(srcW - 1, x0 + 1);
      const fx = sx - x0;
      const i00 = (y0 * srcW + x0) * 4;
      const i10 = (y0 * srcW + x1) * 4;
      const i01 = (y1 * srcW + x0) * 4;
      const i11 = (y1 * srcW + x1) * 4;
      const di = (y * dstW + x) * 4;
      for (let c = 0; c < 4; c++) {
        const v0 = src[i00 + c] * (1 - fx) + src[i10 + c] * fx;
        const v1 = src[i01 + c] * (1 - fx) + src[i11 + c] * fx;
        out[di + c] = Math.round(v0 * (1 - fy) + v1 * fy);
      }
    }
  }
  return out;
}

export async function convertRigToCubismPackage(
  inputPath: string,
  outputZipPath: string,
  modelIdOverride?: string
): Promise<{
  outputZipPath: string;
  modelId: string;
  width: number;
  height: number;
  layerCount: number;
  bytes: number;
}> {
  const absInput = path.resolve(inputPath);
  const stat = await fs.stat(absInput);
  let manifestDir: string;
  let manifest: { name?: string; width?: number; height?: number; landmarks?: AvatarLandmarks; parts?: ManifestPart[] };
  let readPartBuffer: (relFile: string) => Promise<Buffer>;

  if (stat.isFile() && absInput.toLowerCase().endsWith('.zip')) {
    const zip = await JSZip.loadAsync(await fs.readFile(absInput));
    const jsonEntry = zip.file('rig.model.json');
    if (!jsonEntry) throw new Error(`ZIP archive ${absInput} does not contain rig.model.json.`);
    manifest = JSON.parse(await jsonEntry.async('text'));
    manifestDir = path.dirname(absInput);
    readPartBuffer = async (relFile: string) => {
      const entry = zip.file(relFile.replace(/\\/g, '/'));
      if (!entry) throw new Error(`Missing part file in ZIP: ${relFile}`);
      return entry.async('nodebuffer');
    };
  } else {
    const jsonPath = stat.isDirectory() ? path.join(absInput, 'rig.model.json') : absInput;
    manifest = JSON.parse(await fs.readFile(jsonPath, 'utf8'));
    manifestDir = path.dirname(jsonPath);
    readPartBuffer = (relFile: string) => fs.readFile(path.resolve(manifestDir, relFile));
  }

  const rawParts = Array.isArray(manifest.parts) ? manifest.parts : [];
  if (rawParts.length === 0) throw new Error('Manifest contains no parts to export.');

  const decoded = await Promise.all(
    rawParts.map(async (p, idx) => {
      const png = PNG.sync.read(await readPartBuffer(p.file));
      return {
        meta: p,
        idx,
        width: png.width,
        height: png.height,
        rgba: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength),
      };
    })
  );

  const width = Math.max(manifest.width || 0, ...decoded.map((d) => d.width));
  const height = Math.max(manifest.height || 0, ...decoded.map((d) => d.height));
  const displayName = manifest.name?.trim() || path.basename(absInput, path.extname(absInput)) || 'KomaRig_Avatar';
  const modelId = sanitizeCubismModelId(modelIdOverride || displayName);

  const cubismParts: CubismPartSource[] = decoded.map(({ meta, idx, width: pw, height: ph, rgba }) => ({
    id: meta.id || `part_${idx}`,
    name: meta.name || path.basename(meta.file, '.png'),
    role: (meta.role || 'custom') as PartRole,
    zIndex: typeof meta.zIndex === 'number' ? meta.zIndex : idx * 10,
    rgba: resampleRgbaBilinear(rgba, pw, ph, width, height),
    opacity: meta.opacity ?? 1,
    visible: meta.visible ?? true,
    physicsWeight: meta.physicsWeight,
    followHead: meta.followHead,
    pivot: meta.pivot,
  }));

  const { psdBytes, mappings } = buildCubismGroupedPsd({
    name: displayName,
    width,
    height,
    landmarks: manifest.landmarks,
    parts: cubismParts,
  });
  const physicsJson = buildCubismPhysics3Json(cubismParts);
  const vtubeJson = buildVTubeStudioTemplateJson(modelId, displayName);
  const readmeText = buildCubismReadmeText(displayName, modelId, mappings);

  const outZip = new JSZip();
  outZip.file(`${modelId}_cubism.psd`, psdBytes);
  outZip.file(`${modelId}.physics3.json`, JSON.stringify(physicsJson, null, 2));
  outZip.file(`${modelId}.vtube.json`, JSON.stringify(vtubeJson, null, 2));
  outZip.file(
    'cubism_rig_guide.json',
    JSON.stringify(
      {
        schema: 'komarig-cubism/v1',
        modelId,
        displayName,
        width,
        height,
        landmarks: manifest.landmarks,
        layers: mappings,
      },
      null,
      2
    )
  );
  outZip.file('README_Cubism_VTS.txt', readmeText);

  const buf = await outZip.generateAsync({ type: 'nodebuffer' });
  const absOut = path.resolve(outputZipPath);
  await fs.mkdir(path.dirname(absOut), { recursive: true });
  await fs.writeFile(absOut, buf);

  return {
    outputZipPath: absOut,
    modelId,
    width,
    height,
    layerCount: mappings.length,
    bytes: buf.length,
  };
}

async function cliMain() {
  const [inputArg, outputArg, modelIdArg] = process.argv.slice(2);
  if (!inputArg || !outputArg) {
    console.error('Usage: npm run layers-to-cubism -- <rig.zip|rig.model.json|dir> <output_cubism_vts.zip> [modelId]');
    process.exit(1);
  }
  const result = await convertRigToCubismPackage(inputArg, outputArg, modelIdArg);
  console.log(
    `[layers-to-cubism] Wrote ${result.outputZipPath} (modelId=${result.modelId}, ${result.width}x${result.height}, ${result.layerCount} layers, ${(result.bytes / 1024 / 1024).toFixed(2)} MB)`
  );
}

const isEntryPoint = (() => {
  const argv1 = process.argv[1];
  if (!argv1) return false;
  const self = new URL(import.meta.url);
  const selfPath = process.platform === 'win32'
    ? decodeURIComponent(self.pathname.replace(/^\//, '')).replace(/\//g, '\\').toLowerCase()
    : decodeURIComponent(self.pathname);
  const entryPath = path.resolve(argv1);
  return (process.platform === 'win32' ? entryPath.toLowerCase() : entryPath) === selfPath;
})();

if (isEntryPoint) {
  cliMain().catch((err) => {
    console.error('[layers-to-cubism] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
