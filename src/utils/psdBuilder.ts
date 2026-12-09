import { writePsdUint8Array, type Layer, type Psd } from 'ag-psd';

export interface PsdLayerInput {
  name: string;
  /** Full-canvas straight-alpha RGBA pixel buffer (width * height * 4 bytes). */
  rgba: Uint8ClampedArray;
  /** Layer opacity in [0, 1]. Defaults to 1. */
  opacity?: number;
  /** Whether the layer is hidden in the PSD stack. Defaults to false. */
  hidden?: boolean;
}

export interface BuildPsdInput {
  width: number;
  height: number;
  /** Layers ordered from bottom (lowest zIndex) to top (highest zIndex). */
  layers: PsdLayerInput[];
}

function clampOpacity(opacity?: number): number {
  if (typeof opacity !== 'number' || !Number.isFinite(opacity)) return 1;
  return Math.min(1, Math.max(0, opacity));
}

function trimTransparentBounds(
  rgba: Uint8ClampedArray,
  width: number,
  height: number
): { left: number; top: number; right: number; bottom: number; data: Uint8ClampedArray } | null {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;

  for (let y = 0; y < height; y++) {
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (rgba[rowOffset + x * 4 + 3] !== 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;

  const cropW = maxX - minX + 1;
  const cropH = maxY - minY + 1;
  if (minX === 0 && minY === 0 && cropW === width && cropH === height) {
    return { left: 0, top: 0, right: width, bottom: height, data: rgba };
  }

  const cropped = new Uint8ClampedArray(cropW * cropH * 4);
  for (let y = 0; y < cropH; y++) {
    const srcStart = ((minY + y) * width + minX) * 4;
    const dstStart = y * cropW * 4;
    cropped.set(rgba.subarray(srcStart, srcStart + cropW * 4), dstStart);
  }
  return {
    left: minX,
    top: minY,
    right: maxX + 1,
    bottom: maxY + 1,
    data: cropped,
  };
}

/**
 * Alpha-composite visible layers bottom-to-top using Porter-Duff source-over
 * so PSD viewers (Krita, Photoshop, OS thumbnails) get a crisp merged preview.
 */
export function compositeRgbaLayers(width: number, height: number, layers: PsdLayerInput[]): Uint8ClampedArray {
  const pixelCount = width * height;
  const out = new Uint8ClampedArray(pixelCount * 4);

  for (const layer of layers) {
    if (layer.hidden) continue;
    const layerOpacity = clampOpacity(layer.opacity);
    if (layerOpacity <= 0) continue;

    const src = layer.rgba;
    if (src.length !== out.length) {
      throw new Error(
        `Layer "${layer.name}" buffer length ${src.length} does not match ${width}x${height}x4 (${out.length}).`
      );
    }

    for (let i = 0; i < out.length; i += 4) {
      const sa = (src[i + 3] / 255) * layerOpacity;
      if (sa <= 0) continue;

      const da = out[i + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 0) continue;

      const invOutA = 1 / outA;
      const daFactor = da * (1 - sa);
      out[i] = Math.round((src[i] * sa + out[i] * daFactor) * invOutA);
      out[i + 1] = Math.round((src[i + 1] * sa + out[i + 1] * daFactor) * invOutA);
      out[i + 2] = Math.round((src[i + 2] * sa + out[i + 2] * daFactor) * invOutA);
      out[i + 3] = Math.round(outA * 255);
    }
  }

  return out;
}

/**
 * Encode RGBA layers into a Krita / Photoshop / Clip Studio / Live2D compatible
 * 8-bit RGBA PSD buffer (PackBits RLE, Unicode layer names, transparent canvas,
 * tight per-layer bounds, and pre-composited preview image).
 * Pure typed-array implementation: requires no browser or node-canvas runtime.
 */
export function buildMultiLayerPsd(input: BuildPsdInput): Uint8Array {
  const { width, height, layers } = input;
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new Error(`Invalid PSD dimensions: ${width}x${height}`);
  }
  if (layers.length === 0) {
    throw new Error('At least one layer is required to build a PSD.');
  }

  const expectedLen = width * height * 4;
  const children: Layer[] = layers.map((layer) => {
    if (layer.rgba.length !== expectedLen) {
      throw new Error(
        `Layer "${layer.name}" buffer length ${layer.rgba.length} does not match ${width}x${height}x4 (${expectedLen}).`
      );
    }
    const trimmed = trimTransparentBounds(layer.rgba, width, height);
    if (!trimmed) {
      return {
        name: layer.name,
        left: 0,
        top: 0,
        right: 0,
        bottom: 0,
        opacity: clampOpacity(layer.opacity),
        hidden: Boolean(layer.hidden),
        blendMode: 'normal',
      };
    }
    return {
      name: layer.name,
      left: trimmed.left,
      top: trimmed.top,
      right: trimmed.right,
      bottom: trimmed.bottom,
      opacity: clampOpacity(layer.opacity),
      hidden: Boolean(layer.hidden),
      blendMode: 'normal',
      imageData: {
        width: trimmed.right - trimmed.left,
        height: trimmed.bottom - trimmed.top,
        data: trimmed.data,
      },
    };
  });

  const composite = compositeRgbaLayers(width, height, layers);
  const psd: Psd = {
    width,
    height,
    channels: 4,
    bitsPerChannel: 8,
    colorMode: 3, // RGB
    children,
    imageData: {
      width,
      height,
      data: composite,
    },
  };

  return writePsdUint8Array(psd, {
    trimImageData: false,
    noBackground: true,
    generateThumbnail: false,
  });
}
