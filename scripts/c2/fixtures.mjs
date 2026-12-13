import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { packDocumentPackage, unpackDocumentPackage } from '../../src/cloud/package.mjs';
import { createAllFixtures, seriesCardFixture } from '../../research/drive-cloud-c0/fixtures.mjs';

// Test data only. Replace C0's artificial WOFF signature with real licensed faces.
export async function examples() {
  const fixtures = createAllFixtures();
  const rich = fixtures.find(f => f.name === 'complex-rich-text');
  rich.fonts = await Promise.all(['DejaVuSans', 'DejaVuSans-Bold'].map(async (name,i) => ({
    id:'face-' + i, family:'C2 Demo', name:'C2 Demo', weight:i ? 700 : 400, style:'normal',
    data:'data:font/ttf;base64,' + (await readFile(new URL('../../tests/fixtures/fonts/' + name + '.ttf', import.meta.url))).toString('base64'),
  })));
  const text = rich.doc.elements[0];
  Object.assign(text, { fontFamily:'C2 Demo', fontWeight:'400', textMode:'horizontal', strokeWidth:1, stroke:'#8441bf' });
  text.textRuns[0].style.fontFamily = text.fontFamily;
  const gradient = (mode, id) => ({
    fillType:'gradient', gradientMode:mode, gradientStart:{x:0.25,y:0.25}, gradientEnd:{x:0.9,y:0.9},
    gradientStops:[{id:id+'-1',pos:0,color:'#6546b8',alpha:100},{id:id+'-2',pos:100,color:'#2b1e4a',alpha:90}],
  });
  const [background, heading] = fixtures.find(f => f.name === 'single-card').doc.elements;
  Object.assign(background,gradient('linear','bg'));
  Object.assign(heading,gradient('radial','title'));
  const photo = fixtures.find(f => f.name === 'raster-and-masks').doc.elements[0];
  Object.assign(photo,{fillType:'image',fillOpacity:100,flipX:true,rotation:7});
  const series = seriesCardFixture();
  series.name = 'series-template';
  Object.assign(series.doc, { type:'template', id:'series-template', title:'Серия шаблонов' });
  const third = series.doc.slides[2];
  third.elements.push({...series.doc.slides[1].elements[0], id:'hidden', visible:false, locked:true});
  const graph = fixtures.find(f => f.name === 'non-figma-native').doc;
  graph.elements[0].vectorParts = [
    { d:'M10 10 H90 V90 H10 Z',matrix:[1,0,0,1,0,0] },
    { d:'M5 5 H95 V95 H5 Z',matrix:[0.5,0,0,0.5,25,25] },
  ];
  graph.groups.push({ id:'outer', name:'Контейнер', locked:true, visible:true });
  graph.groups[0].parentId = 'outer';
  return [...fixtures, series];
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dir = process.argv[2] || 'work/c2';
  await mkdir(dir, {recursive:true});
  for (const fixture of await examples()) {
    const { bytes } = await packDocumentPackage({
      ...fixture, packageId:'pkg-' + fixture.name, revisionId:'rev-' + fixture.name, now:'2026-12-13T00:00:00Z',
    });
    const { doc } = await unpackDocumentPackage(bytes);
    if (JSON.stringify(doc) !== JSON.stringify(fixture.doc)) throw Error('Round-trip failed: ' + fixture.name);
    await writeFile(join(dir,fixture.name + '.kartodoc'), bytes);
    console.log(fixture.name,bytes.length);
  }
  await writeFile(join(dir,'DejaVu-LICENSE.txt'),await readFile(new URL('../../tests/fixtures/fonts/LICENSE.txt', import.meta.url)));
}
