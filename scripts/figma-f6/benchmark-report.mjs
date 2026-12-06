import { readFile } from 'node:fs/promises';

const file = process.argv[2] ?? 'integrations/figma/dist/browser-measurements.json';
const { environment, metrics } = JSON.parse(await readFile(file, 'utf8'));
const labels = new Map([
  ['Время мс', 'roundTrip'], ['Порции всего', 'chunks'], ['Сообщения всего', 'messages'],
  ['ui-prepare-ms', 'prepare'], ['ui-hash-ms', 'uiHash'], ['ui-copy-ms', 'uiCopy'],
  ['upload-ack-wait-ms', 'ack'], ['upload-ms', 'upload'], ['download-ms', 'download'],
  ['probe-host-hash-ms', 'hostHash'], ['probe-host-append-ms', 'hostAppend'], ['probe-host-slice-ms', 'hostSlice'],
]);
const groups = new Map();
for (const { mib, chunkKiB, report } of metrics) {
  const values = {};
  for (const [label, key] of labels) {
    const line = report.split('\n').find(line => line.startsWith(label + ' '));
    if (line) values[key] = Number(line.slice(label.length + 1));
  }
  if (!Number.isFinite(values.roundTrip) || values.roundTrip <= 0) throw new Error('Invalid sample');
  const key = mib + '/' + chunkKiB;
  const group = groups.get(key) ?? [];
  group.push(values);
  groups.set(key, group);
}
const median = values => {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const lines = [
  '# Транспорт между реальными iframe и эмулятором Figma',
  '',
  environment,
  '',
  'Скорость обозначает суммарный объём в обоих направлениях, делённый на полное время. Скорость сравнивается с порцией 128 КиБ при таком же размере. Паузы внутри Plugin API, его сериализацию и пиковую память этот тест не измеряет.',
  '',
  '| МиБ в сторону | Порция, КиБ | Повторы | Round trip, медиана мс [min–max] | МиБ/с | Изменение скорости | Сообщения |',
  '| ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
const phaseLines = [
  '', '| МиБ | КиБ | Подготовка | SHA UI / sandbox | Копии UI / сборка / slice | Ожидание ACK | Upload / download |',
  '| ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
];
for (const [key, samples] of groups) {
  const [mib, chunk] = key.split('/').map(Number);
  const times = samples.map(sample => sample.roundTrip);
  const duration = median(times);
  const baseline = median(groups.get(mib + '/128').map(sample => sample.roundTrip));
  const pct = 100 * (baseline / duration - 1);
  lines.push(`| ${mib} | ${chunk} | ${times.length} | ${duration} [${Math.min(...times)}–${Math.max(...times)}] | ${(2000 * mib / duration).toFixed(2)} | ${pct.toFixed(1)}% | ${samples[0].messages} |`);
  const ms = name => median(samples.map(sample => sample[name])).toFixed(2);
  phaseLines.push(`| ${mib} | ${chunk} | ${ms('prepare')} | ${ms('uiHash')} / ${ms('hostHash')} | ${ms('uiCopy')} / ${ms('hostAppend')} / ${ms('hostSlice')} | ${ms('ack')} | ${ms('upload')} / ${ms('download')} |`);
}
console.log([...lines, '', 'Медианы этапов, мс. Ожидание ACK входит во время отправки. Получатель сверяет SHA во всех передачах. Хост echo возвращает SHA уже проверенных байтов.', ...phaseLines].join('\n'));
