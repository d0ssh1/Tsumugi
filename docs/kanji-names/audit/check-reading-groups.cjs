// Exercise the panel's own matching functions without a running server.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const app = path.join(__dirname, '../work/kanji-app2');
const read = name => fs.readFileSync(path.join(app, name), 'utf8');
const examples = JSON.parse(read('examples.json'));
const stories = JSON.parse(read('stories.json')).kanji;
const html = read('index.html');
const helpers = html.slice(html.indexOf('const base = (r)'), html.indexOf('function headReading'));
const {readingGroups, matchSeg, storyHome, hira} = new Function(
  'EX', html.match(/const hira = .*/)[0] + '\n' + helpers +
  '\nreturn {readingGroups, matchSeg, storyHome, hira};'
)(examples);
let checked = 0;
for (const [sign, story] of Object.entries(stories)) {
  const groups = readingGroups(sign);
  const home = storyHome(groups, story.r);
  assert.equal(hira(home.canon.replace(/[.-]/g, '')), hira(story.r), sign);
  for (const [word, kana, , part, type, canon] of examples[sign]) {
    const found = matchSeg(groups, part, word);
    assert.deepEqual([found.kind, found.canon], [type, canon], sign + ' ' + word + ' ' + kana);
    checked++;
  }
}
console.log('Stories', Object.keys(stories).length, 'examples', checked);
