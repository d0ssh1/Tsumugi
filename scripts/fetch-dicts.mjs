// Скачивает словари, которые расширение устанавливает само: частоты JPDB и интонацию Kanjium.
// Файлы ложатся в public/dicts/ (в git не попадают) и при сборке копируются в dist/.
// Запуск: npm run dicts. С аргументом (freq или pitch) — только словари этого вида.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const DIR = join(import.meta.dirname, '..', 'public', 'dicts');
const ALL = [
  {
    file: 'JPDB_v2.2_Frequency_Kana_2024-10-13.zip',
    kind: 'freq',
    url: 'https://github.com/Kuuuube/yomitan-dictionaries/raw/main/dictionaries/JPDB_v2.2_Frequency_Kana_2024-10-13.zip',
  },
  {
    file: 'accents.txt',
    kind: 'pitch',
    url: 'https://raw.githubusercontent.com/mifunetoshiro/kanjium/master/data/source_files/raw/accents.txt',
  },
];

const only = process.argv[2];
const DICTS = only ? ALL.filter((dict) => dict.kind === only) : ALL;

await mkdir(DIR, { recursive: true });
for (const dict of DICTS) {
  process.stdout.write(`${dict.file}… `);
  const response = await fetch(dict.url);
  if (!response.ok) throw new Error(`${dict.url}: ${response.status}`);
  const data = Buffer.from(await response.arrayBuffer());
  await writeFile(join(DIR, dict.file), data);
  console.log(`${(data.length / 1e6).toFixed(1)} МБ`);
}
await writeFile(join(DIR, 'list.json'), JSON.stringify(DICTS.map(({ file, kind }) => ({ file, kind })), null, 2));
console.log('Готово: словари установятся сами при следующей загрузке расширения.');
