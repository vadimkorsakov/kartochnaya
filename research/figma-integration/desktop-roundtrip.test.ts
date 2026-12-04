import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { analyzeProject } from '../../src/model/project-integrity.mjs';
import { validatePacket } from './exchange.ts';
import { template } from './fixtures/model.mjs';
import { fromExchange } from './kartochnaya.mjs';

const near = (actual: number, expected: number, delta = 0.0001) =>
  assert.ok(Math.abs(actual - expected) < delta, `${actual} ≈ ${expected}`);

test('the accepted Desktop packet retains native edits, structure and resources through decode', () => {
  const input = JSON.parse(readFileSync(new URL('./fixtures/figma-desktop.f0.json', import.meta.url), 'utf8'));
  const { packet, bytes } = validatePacket(input);
  const converted = fromExchange(input, { projectId: 'test-project', now: 1, generateId: randomUUID });
  const dir = process.env.FIGMA_F0_ACCEPTANCE_DIR;
  const output = dir ? JSON.parse(readFileSync(join(dir, 'document-1.json'), 'utf8'))
    : { format: 'kartochnaya-v1', document: converted.documents[0] };
  const diagnostics = dir ? JSON.parse(readFileSync(join(dir, 'diagnostics.json'), 'utf8')) : converted.diagnostics;
  assert.equal(output.format, 'kartochnaya-v1');
  assert.equal(packet.producer, 'figma');
  assert.equal(packet.documents.length, 1);
  assert.equal(packet.documents[0].slides.length, 1);
  assert.equal(converted.documents.length, 1);
  const source = packet.documents[0];
  const [slide] = source.slides;
  const [background, main] = slide.nodes;
  assert.equal(main.kind, 'group');
  const [base, photo, text, nested] = main.children;
  assert.equal(nested.kind, 'group');
  const [second, reflected] = nested.children;
  assert.ok(text.kind === 'text' && text.text && text.meta);
  assert.ok(photo.kind === 'rect' && photo.image && second.kind === 'rect' && second.image);
  assert.equal(reflected.kind, 'ellipse');
  assert.equal(base.kind, 'ellipse');

  const [asset] = packet.assets;
  assert.equal(packet.assets.length, 1);
  assert.equal(photo.image.id, asset.id);
  assert.equal(second.image.id, asset.id);
  const png = bytes.get(asset.id)!;
  assert.equal(createHash('sha256').update(png).digest('hex'), asset.id);
  assert.deepEqual(Buffer.from(png), readFileSync(new URL('../../tests/fixtures/sample.png', import.meta.url)));

  const doc = output.document;
  assert.equal(doc.type, source.kind);
  assert.equal(doc.type, 'template');
  assert.equal(doc.width, 420);
  assert.equal(doc.height, 300);
  assert.equal(doc.background, slide.background?.color);
  near(doc.backgroundAlpha, 100 * slide.background!.opacity);
  const checked = analyzeProject({ id: doc.projectId }, [doc]);
  assert.deepEqual(checked.errors, []);
  assert.deepEqual(checked.warnings, []);

  const originalNodes = [background, base, photo, text, second, reflected];
  assert.deepEqual(doc.elements.map(e => e.name), originalNodes.map(n => n.name));
  assert.deepEqual(doc.groups.map(g => g.name), [main.name, nested.name]);
  const allIds = [doc.id, ...doc.elements.map(e => e.id), ...doc.groups.map(g => g.id)];
  assert.equal(new Set(allIds).size, allIds.length);
  const originalIds = [source.id, slide.id, ...[...originalNodes, main, nested].map(n => n.id)];
  for (const id of allIds) {
    assert.match(id, /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    assert.ok(!originalIds.includes(id));
  }
  const [mainGroup, nestedGroup] = doc.groups;
  assert.equal(mainGroup.parentId, null);
  assert.equal(nestedGroup.parentId, mainGroup.id);
  assert.deepEqual(doc.elements.map(e => e.groupId),
    [null, mainGroup.id, mainGroup.id, mainGroup.id, nestedGroup.id, nestedGroup.id]);
  for (const [index, node] of [...originalNodes, main, nested].entries()) {
    const target = [...doc.elements, ...doc.groups][index];
    assert.equal(target.visible, node.visible);
    assert.equal(target.locked, node.locked);
    if (node.kind !== 'group') near(target.opacity, node.opacity * 100);
  }

  const [, localBase, localPhoto, localText, localSecond, localReflected] = doc.elements;
  assert.equal(localBase.fill, base.fill?.color);
  assert.equal(localBase.fill, '#ff0004');
  assert.equal(photo.meta?.clipBase, base.meta?.origin);
  assert.equal(localPhoto.clipped, true);
  assert.equal(localPhoto.clipBaseId, localBase.id);
  for (const image of [localPhoto, localSecond]) {
    assert.equal(image.fillType, 'image');
    assert.equal(image.imageSrc, 'data:image/png;base64,' + asset.data);
  }

  // Compare transformed local corners, including a reflection. The editor rotates around the center.
  for (const [node, layer] of [[second, localSecond], [reflected, localReflected]] as const) {
    const [[a, b, tx], [c, d, ty]] = node.transform;
    const radians = layer.rotation * Math.PI / 180;
    for (const [u, v] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const dx = (u - 0.5) * layer.w * (layer.flipX ? -1 : 1);
      const dy = (v - 0.5) * layer.h * (layer.flipY ? -1 : 1);
      near(layer.x + layer.w / 2 + Math.cos(radians) * dx - Math.sin(radians) * dy,
        tx + a * u * node.w + b * v * node.h);
      near(layer.y + layer.h / 2 + Math.sin(radians) * dx + Math.cos(radians) * dy,
        ty + c * u * node.w + d * v * node.h);
    }
  }
  near(localSecond.x, 235);
  near(localSecond.y, 121.395516);
  near(localSecond.rotation, 12.5);
  assert.ok(localSecond.y < template.elements[4].y);
  assert.notEqual(localReflected.flipX, localReflected.flipY);

  assert.notEqual(text.meta.text, text.text.value);
  assert.ok(text.meta.paragraphRuns?.length && text.meta.typography && text.meta.autoFontSize);
  assert.equal(localText.text, text.text.value);
  assert.ok(localText.text.includes('e\u0301\n\nПроверка обратного импорта\n'));
  assert.ok(localText.text.includes('👩‍💻'));
  assert.equal(localText.paragraphRuns, undefined);
  assert.equal(localText.typography, undefined);
  assert.equal(localText.autoFontSize, false);
  assert.equal(localText.textRuns.length, text.text.runs.length);
  for (const { start, end, font, fill, size, decoration } of text.text.runs) {
    const range = localText.textRuns.find(r => r.start === start && r.end === end);
    assert.ok(range);
    const effective = { ...localText, ...range.style };
    assert.equal(effective.fontFamily, font.family);
    assert.equal(effective.fontSize, size);
    assert.equal(effective.fontWeight, font.style === 'Bold' ? '700' : '400');
    assert.equal(effective.textColor, fill?.color);
    assert.equal(effective.underline, decoration === 'UNDERLINE');
    assert.equal(effective.strikethrough, decoration === 'STRIKETHROUGH');
  }
  assert.deepEqual(diagnostics, [...packet.diagnostics, { code: 'stale-text-metadata', node: text.id }]);
});
