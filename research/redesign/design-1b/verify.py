"""Проверка ссылок, доказательств, идентификаторов и покрытия из корня репозитория."""
import json
import re
from collections import Counter
from pathlib import Path
from subprocess import run

r = Path(__file__).resolve().parent
root = r.parents[2]
d = root / 'docs/redesign/design-1b'


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


for file in [*r.glob("*.json"), *d.glob("*.json")]:
    read(file)
for md in d.glob("*.md"):
    for path in re.findall(r'\]\(([^)#]+)\)', md.read_text()):
        if not path.startswith('https://'):
            assert (md.parent / path).is_file(), (md, path)
for script in r.glob('*.cjs'):
    run(['node', '--check', script], check=True)
for script in r.glob('*.sh'):
    run(['bash', '-n', script], check=True)
for file in r.glob('*.html'):
    html = file.read_text()
    assert '<html lang="ru">' in html
    assert not re.search(r'(?:href|src)="https?://', html)
    for js in re.findall(r'<script>(.*?)</script>', html, re.S):
        run(['node', '--check', '-'], text=True, input=js, check=True)

commands = read(d / 'command-registry.json')
migration = (d / 'feature-migration-map.md').read_text()
assert len(commands) == len({row['id'] for row in commands}) == 550
assert len({row['area'] for row in commands}) == 43
assert len(re.findall(r'^\|[a-zA-Z]+\.\d+\|', migration, re.M)) == len(commands)
lengths = {}
for row in commands:
    assert f"|{row['id']}|{row['action']}|" in migration
    assert row['relatedTests'] and all((root / p).is_file() for p in row['relatedTests'])
    module = root / row['module']
    if module not in lengths:
        lengths[module] = len(module.read_text().splitlines())
    assert 1 <= row['anchorLine'] <= lengths[module], row['id']
issues = read(d / 'findings.json')
audit = (d / 'ux-audit.md').read_text()
assert Counter(row['severity'] for row in issues) == dict(P0=2, P1=10, P2=15, P3=2)
for i, row in enumerate(issues, 1):
    assert row['id'] == f'UX-{i:03}'
    assert f"### {row['id']} · {row['severity']}" in audit
    for field in ('area','platform','evidence','currentBehavior','impact','recommendation',
                  'affectedFiles','dependencies','effort','acceptanceCriteria'):
        assert row[field], (row['id'], field)
    for src in row['affectedFiles']:
        assert (root / src).is_file(), (row['id'], src)
journeys = (d / 'user-journeys.md').read_text()
assert len(re.findall(r'^\|\d\d · ', journeys, re.M)) == 52
assert len(list((r / 'screens').glob('*.webp'))) == 54
assert len(read(r / 'bindings.json')) == 53
assert len(read(r / 'baseline.json')['matrix']) == 91
assert len(read(r / 'comparison.json')['C']) == 91
assert len(read(r / 'paired.json')) == 4
for sample in read(r / 'layers.json'):
    assert sample['total'] == 120 and not sample['visible']
print('Проверены ссылки, сценарии, исходники, карта переноса и результаты измерений')
