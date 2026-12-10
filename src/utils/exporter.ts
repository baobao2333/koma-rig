import JSZip from 'jszip';
import type { AvatarModel } from '../types/rig';
import {
  buildCubismGroupedPsd,
  buildCubismPhysics3Json,
  buildCubismReadmeText,
  buildVTubeStudioTemplateJson,
  sanitizeCubismModelId,
  type CubismPartSource,
} from './cubismBuilder';
import { buildMultiLayerPsd, type PsdLayerInput } from './psdBuilder';

export {
  exportRigBundleZip,
  exportHistoryBackupZip,
  importRigFromFile,
  type ImportBundleResult,
} from './rigArchive';

function loadImageElement(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`无法加载图层图片：${url.slice(0, 80)}`));
    img.src = url;
  });
}

function triggerDownload(blob: Blob, filename: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

function sanitizeFileStem(name: string): string {
  return name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_') || 'komarig_avatar';
}

/**
 * Export all decomposed RGBA layers as a multi-layer PSD file (compatible with
 * Krita, Photoshop, Clip Studio Paint, and Live2D Cubism), ordered bottom-to-top
 * by zIndex with Unicode layer names, opacity, and visibility preserved.
 */
export async function exportRigLayersPsd(model: AvatarModel): Promise<void> {
  const sortedParts = [...model.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (sortedParts.length === 0) {
    throw new Error('当前模型没有可导出的图层。');
  }

  const loaded = await Promise.all(
    sortedParts.map(async (part) => ({
      part,
      img: await loadImageElement(part.imageUrl),
    }))
  );

  // Use the highest natural resolution across parts so high-res 2K/4K layers stay sharp.
  const width = Math.max(model.width || 0, ...loaded.map(({ img }) => img.naturalWidth || 0)) || 1024;
  const height = Math.max(model.height || 0, ...loaded.map(({ img }) => img.naturalHeight || 0)) || 1024;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('浏览器 Canvas 2D 上下文初始化失败，无法生成 PSD。');
  }

  const layers: PsdLayerInput[] = loaded.map(({ part, img }) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return {
      name: `${String(part.zIndex).padStart(2, '0')}_${part.name}`,
      rgba: new Uint8ClampedArray(data),
      opacity: part.opacity,
      hidden: !part.visible,
    };
  });

  const psdBytes = buildMultiLayerPsd({ width, height, layers });
  const blob = new Blob([psdBytes.buffer.slice(psdBytes.byteOffset, psdBytes.byteOffset + psdBytes.byteLength) as ArrayBuffer], {
    type: 'image/vnd.adobe.photoshop',
  });
  triggerDownload(blob, `${sanitizeFileStem(model.name)}_layers.psd`);
}

/**
 * Export a Live2D Cubism Editor & VTube Studio workflow bundle (.zip) containing:
 * - <modelId>_cubism.psd: hierarchically grouped 8-bit RGBA PSD matching Cubism template structure
 * - <modelId>.physics3.json: Cubism SDK v3 pendulum physics preset (HairFront / HairSide / HairBack)
 * - <modelId>.vtube.json: VTube Studio parameter mapping template
 * - cubism_rig_guide.json & README_Cubism_VTS.txt: step-by-step Cubism Free -> .moc3 -> VTS instructions
 */
export async function exportCubismPackageZip(model: AvatarModel): Promise<void> {
  const sortedParts = [...model.parts].sort((a, b) => a.zIndex - b.zIndex);
  if (sortedParts.length === 0) {
    throw new Error('当前模型没有可导出的图层。');
  }

  const loaded = await Promise.all(
    sortedParts.map(async (part) => ({
      part,
      img: await loadImageElement(part.imageUrl),
    }))
  );

  const width = Math.max(model.width || 0, ...loaded.map(({ img }) => img.naturalWidth || 0)) || 1024;
  const height = Math.max(model.height || 0, ...loaded.map(({ img }) => img.naturalHeight || 0)) || 1024;

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('浏览器 Canvas 2D 上下文初始化失败，无法生成 Cubism 导出包。');
  }

  const cubismParts: CubismPartSource[] = loaded.map(({ part, img }) => {
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const { data } = ctx.getImageData(0, 0, width, height);
    return {
      id: part.id,
      name: part.name,
      role: part.role,
      zIndex: part.zIndex,
      rgba: new Uint8ClampedArray(data),
      opacity: part.opacity,
      visible: part.visible,
      physicsWeight: part.physicsWeight,
      followHead: part.followHead,
      pivot: part.pivot,
    };
  });

  const modelId = sanitizeCubismModelId(model.name);
  const { psdBytes, mappings } = buildCubismGroupedPsd({
    name: model.name,
    width,
    height,
    landmarks: model.landmarks,
    parts: cubismParts,
  });
  const physicsJson = buildCubismPhysics3Json(cubismParts);
  const vtubeJson = buildVTubeStudioTemplateJson(modelId, model.name);
  const readmeText = buildCubismReadmeText(model.name, modelId, mappings);

  const zip = new JSZip();
  zip.file(`${modelId}_cubism.psd`, psdBytes);
  zip.file(`${modelId}.physics3.json`, JSON.stringify(physicsJson, null, 2));
  zip.file(`${modelId}.vtube.json`, JSON.stringify(vtubeJson, null, 2));
  zip.file(
    'cubism_rig_guide.json',
    JSON.stringify(
      {
        schema: 'komarig-cubism/v1',
        modelId,
        displayName: model.name,
        width,
        height,
        landmarks: model.landmarks,
        layers: mappings,
      },
      null,
      2
    )
  );
  zip.file('README_Cubism_VTS.txt', readmeText);

  const content = await zip.generateAsync({ type: 'blob' });
  triggerDownload(content, `${sanitizeFileStem(model.name)}_cubism_vts.zip`);
}
