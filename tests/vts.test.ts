import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { PNG } from 'pngjs';
import { convertRigToCubismPackage } from '../scripts/layers-to-cubism.js';
import type { CubismPartSource } from '../src/utils/cubismBuilder.js';
import { packAtlas } from '../src/utils/vts/atlas.js';
import { buildVtsPackage } from '../src/utils/vts/package.js';

test('the CLI converts a legacy layer bundle into a self-contained animated model', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'koma-vts-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const archive = new JSZip();
  const roles = ['body', 'head_base', 'eye_l', 'eye_r', 'eye_closed', 'mouth', 'mouth_open', 'front_hair', 'back_hair'];
  const parts = roles.map((role) => ({ role, file: role + '.png', visible: role !== 'back_hair' }));
  const layer = new PNG({ width: 16, height: 24 });
  layer.data.fill(255);
  for (const part of parts) archive.file(part.file, PNG.sync.write(layer));
  archive.file('rig.model.json', JSON.stringify({ name: 'Test', parts }));
  const input = path.join(dir, 'parts.zip');
  const output = path.join(dir, 'runtime.zip');
  await writeFile(input, await archive.generateAsync({ type: 'nodebuffer' }));
  const result = await convertRigToCubismPackage(input, output, 'Avatar', 'runtime');
  assert.equal(result.layerCount, 9); // One hidden layer and two independent closed eyelids.

  const zip = await JSZip.loadAsync(await readFile(output), { checkCRC32: true });
  const folder = zip.folder('Avatar')!;
  const json = async (name: string) => JSON.parse(await folder.file(name)!.async('string'));
  const model = await json('Avatar.model3.json');
  const refs = model.FileReferences;
  const display = await json(refs.DisplayInfo);
  assert.deepEqual(model.Groups.map((group: { Ids: string[] }) => group.Ids), [
    ['ParamEyeLOpen', 'ParamEyeROpen'], ['ParamMouthOpenY'],
  ]);
  const atlas = PNG.sync.read(await folder.file(refs.Textures[0])!.async('nodebuffer'));
  assert.equal(atlas.width, 512);
  assert.equal(atlas.data[(4 * atlas.width + 4) * 4 + 3], 255);
  const physics = await json(refs.Physics);
  assert.equal(physics.Meta.PhysicsSettingCount, 1);
  assert.equal(physics.Meta.TotalInputCount, physics.PhysicsSettings[0].Input.length);
  assert.equal(physics.PhysicsSettings[0].Output[0].Destination.Id, 'ParamHairFront');

  // Read the Cubism 3.00 section table independently of the writer.
  const moc = await folder.file(refs.Moc)!.async('nodebuffer');
  assert.equal(moc.toString('ascii', 0, 4), 'MOC3');
  assert.equal(moc[4], 1);
  const section = (index: number) => moc.readUInt32LE(64 + index * 4);
  assert.equal(moc.readUInt32LE(section(0) + 4 * 4), result.layerCount);
  assert.equal(moc.readUInt32LE(section(0) + 5 * 4), display.Parameters.length);
  assert.equal(moc.readFloatLE(section(1) + 12), 16);
  assert.equal(moc.readFloatLE(section(1) + 16), 24);
  for (const [i, param] of display.Parameters.entries()) {
    const start = section(50) + i * 64;
    assert.equal(moc.toString('ascii', start, moc.indexOf(0, start)), param.Id);
  }
});

test('a body-only model omits unavailable tracking groups and physics, and rejects empty artwork', async () => {
  const body: CubismPartSource = {
    id: 'body', name: 'Body', role: 'body', zIndex: 1, rgba: new Uint8ClampedArray([1, 2, 3, 255]),
  };
  const input = { name: '身体', width: 1, height: 1, parts: [body] };
  const encode = async (data: Uint8ClampedArray, size: number) => {
    const png = new PNG({ width: size, height: size });
    png.data = Buffer.from(data);
    return PNG.sync.write(png);
  };
  const { zip, modelId } = await buildVtsPackage(input, encode);
  const model = JSON.parse(await zip.file(`${modelId}/${modelId}.model3.json`)!.async('string'));
  assert.deepEqual(model.Groups, []);
  assert.equal(model.FileReferences.Physics, undefined);
  body.rgba.fill(0);
  await assert.rejects(buildVtsPackage(input, encode), /图层/);
});

test('large layers span atlas pages without changing draw order', () => {
  const part: CubismPartSource = { id: 'a', name: 'A', role: 'custom', zIndex: 0, rgba: new Uint8ClampedArray() };
  const layer = { part, left: 0, top: 0, right: 3000, bottom: 3200, detached: false };
  const { size, pages, tiles } = packAtlas([layer, { ...layer, bottom: 3800 }]);
  assert.equal(size, 4096);
  assert.equal(pages, 2);
  assert.deepEqual(tiles.map((tile) => tile.page), [1, 0]);
});
