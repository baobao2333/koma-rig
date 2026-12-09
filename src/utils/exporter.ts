import JSZip from 'jszip';
import type { AvatarModel } from '../types/rig';

async function fetchBlob(url: string): Promise<Blob> {
  const res = await fetch(url);
  return res.blob();
}

/**
 * Export the current rigged Live2D model as a ZIP bundle containing:
 * - rig.model.json (parts hierarchy, zIndex, depth, pivots, landmarks, mocap parameter schema)
 * - source.png (original transparent character)
 * - parts/<zIndex>_<role>.png (all decomposed transparent RGBA PNG layers)
 */
export async function exportRigBundleZip(model: AvatarModel): Promise<void> {
  const zip = new JSZip();
  const partsFolder = zip.folder('parts')!;

  const manifestParts = [];
  for (const part of [...model.parts].sort((a, b) => a.zIndex - b.zIndex)) {
    const filename = `${String(part.zIndex).padStart(2, '0')}_${part.role}.png`;
    const blob = await fetchBlob(part.imageUrl);
    partsFolder.file(filename, blob);
    manifestParts.push({
      id: part.id,
      name: part.name,
      role: part.role,
      file: `parts/${filename}`,
      zIndex: part.zIndex,
      depth: part.depth,
      pivot: part.pivot,
      followHead: part.followHead,
      physicsWeight: part.physicsWeight,
      meshCols: part.meshCols,
      meshRows: part.meshRows,
      opacity: part.opacity,
      visible: part.visible,
      source: part.source,
    });
  }

  try {
    const srcBlob = await fetchBlob(model.sourceImageUrl);
    zip.file('source.png', srcBlob);
  } catch {
    // optional source image
  }

  const rigJson = {
    schema: 'komarig/v1',
    generator: 'KomaRig (codex-imagegen + Gemini Nano Banana 3)',
    id: model.id,
    name: model.name,
    width: model.width,
    height: model.height,
    createdWith: model.createdWith,
    createdAt: new Date(model.createdAt).toISOString(),
    landmarks: model.landmarks,
    parts: manifestParts,
  };

  zip.file('rig.model.json', JSON.stringify(rigJson, null, 2));

  const content = await zip.generateAsync({ type: 'blob' });
  const a = document.createElement('a');
  const safeName = model.name.replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, '_');
  a.href = URL.createObjectURL(content);
  a.download = `${safeName || 'komarig_avatar'}_parts.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
