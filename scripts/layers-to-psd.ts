import fs from 'node:fs/promises';
import path from 'node:path';
import { PNG } from 'pngjs';
import { buildMultiLayerPsd, type PsdLayerInput } from '../src/utils/psdBuilder.js';

interface ManifestEntry {
  file: string;
  name?: string;
  zIndex?: number;
  opacity?: number;
  visible?: boolean;
}

interface LayerSpec {
  filePath: string;
  name: string;
  zIndex: number;
  opacity: number;
  hidden: boolean;
}

function decodePngRgba(buf: Buffer): { width: number; height: number; rgba: Uint8ClampedArray } {
  const png = PNG.sync.read(buf);
  return {
    width: png.width,
    height: png.height,
    rgba: new Uint8ClampedArray(png.data.buffer, png.data.byteOffset, png.data.byteLength),
  };
}

function defaultLayerName(file: string): string {
  return path.basename(file, path.extname(file));
}

function parseLeadingOrder(file: string, fallback: number): number {
  const m = path.basename(file).match(/^(\d+)/);
  return m ? Number(m[1]) : fallback;
}

async function resolveLayerSpecs(inputPath: string): Promise<LayerSpec[]> {
  const stat = await fs.stat(inputPath);
  if (stat.isFile() && inputPath.toLowerCase().endsWith('.json')) {
    const baseDir = path.dirname(inputPath);
    const parsed = JSON.parse(await fs.readFile(inputPath, 'utf8'));
    const list: ManifestEntry[] = Array.isArray(parsed.parts)
      ? parsed.parts
      : Array.isArray(parsed.layers)
        ? parsed.layers
        : [];
    if (list.length === 0) {
      throw new Error(`Manifest ${inputPath} does not contain a non-empty "parts" or "layers" array.`);
    }
    return list
      .map((entry, idx) => ({
        filePath: path.resolve(baseDir, entry.file),
        name: entry.name || defaultLayerName(entry.file),
        zIndex: typeof entry.zIndex === 'number' ? entry.zIndex : parseLeadingOrder(entry.file, idx),
        opacity: typeof entry.opacity === 'number' ? entry.opacity : 1,
        hidden: entry.visible === false,
      }))
      .sort((a, b) => a.zIndex - b.zIndex);
  }

  if (!stat.isDirectory()) {
    throw new Error(`Input path must be a directory of PNG layers or a manifest JSON: ${inputPath}`);
  }

  const files = (await fs.readdir(inputPath))
    .filter((f) => f.toLowerCase().endsWith('.png'))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));

  if (files.length === 0) {
    throw new Error(`No PNG files found in directory: ${inputPath}`);
  }

  // Optional friendly layer names from sibling layers.manifest.json or rig.model.json
  const nameMap = new Map<string, { name: string; opacity?: number; visible?: boolean }>();
  for (const manifestCandidate of [
    path.join(inputPath, 'layers.manifest.json'),
    path.join(path.dirname(inputPath), 'layers.manifest.json'),
    path.join(path.dirname(inputPath), 'rig.model.json'),
  ]) {
    try {
      const parsed = JSON.parse(await fs.readFile(manifestCandidate, 'utf8'));
      const list: ManifestEntry[] = Array.isArray(parsed.parts)
        ? parsed.parts
        : Array.isArray(parsed.layers)
          ? parsed.layers
          : [];
      for (const entry of list) {
        if (entry.file && entry.name) {
          nameMap.set(path.basename(entry.file).toLowerCase(), {
            name: entry.name,
            opacity: entry.opacity,
            visible: entry.visible,
          });
        }
      }
      if (nameMap.size > 0) break;
    } catch {
      // optional manifest
    }
  }

  return files
    .map((file, idx) => {
      const meta = nameMap.get(file.toLowerCase());
      const order = parseLeadingOrder(file, idx);
      const label = meta?.name ? `${String(order).padStart(2, '0')}_${meta.name}` : defaultLayerName(file);
      return {
        filePath: path.join(inputPath, file),
        name: label,
        zIndex: order,
        opacity: meta?.opacity ?? 1,
        hidden: meta?.visible === false,
      };
    })
    .sort((a, b) => a.zIndex - b.zIndex);
}

export async function convertLayersToPsdFile(inputPath: string, outputPath: string): Promise<{
  width: number;
  height: number;
  layerCount: number;
  bytes: number;
  outputPath: string;
}> {
  const specs = await resolveLayerSpecs(inputPath);
  let width = 0;
  let height = 0;
  const layers: PsdLayerInput[] = [];

  for (const spec of specs) {
    const decoded = decodePngRgba(await fs.readFile(spec.filePath));
    if (width === 0) {
      width = decoded.width;
      height = decoded.height;
    } else if (decoded.width !== width || decoded.height !== height) {
      throw new Error(
        `Layer size mismatch for ${spec.filePath}: got ${decoded.width}x${decoded.height}, expected ${width}x${height}.`
      );
    }
    layers.push({
      name: spec.name,
      rgba: decoded.rgba,
      opacity: spec.opacity,
      hidden: spec.hidden,
    });
  }

  const psdBytes = buildMultiLayerPsd({ width, height, layers });
  const absOut = path.resolve(outputPath);
  await fs.mkdir(path.dirname(absOut), { recursive: true });
  await fs.writeFile(absOut, psdBytes);

  return {
    width,
    height,
    layerCount: layers.length,
    bytes: psdBytes.byteLength,
    outputPath: absOut,
  };
}

async function cliMain() {
  const [inputArg, outputArg] = process.argv.slice(2);
  if (!inputArg || !outputArg) {
    console.error('Usage: npm run layers-to-psd -- <layersDir|manifest.json> <output.psd>');
    process.exit(1);
  }
  const result = await convertLayersToPsdFile(inputArg, outputArg);
  console.log(
    `[layers-to-psd] Wrote ${result.outputPath} (${result.width}x${result.height}, ${result.layerCount} layers, ${(result.bytes / 1024 / 1024).toFixed(2)} MB)`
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
    console.error('[layers-to-psd] Failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
