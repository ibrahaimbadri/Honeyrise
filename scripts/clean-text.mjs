import fs from 'node:fs';
import path from 'node:path';

const replacements = [
  ['\u00E2\u20AC\u201D', '\u2014'], // a-hat e-euro (em dash)
  ['\u00E2\u20AC\u201C', '\u2013'], // en dash
  ['\u00E2\u20AC\u2122', '\u2019'],
  ['\u00E2\u20AC\u0153', '\u201C'],
  ['\u00E2\u20AC\u009D', '\u201D'],
  ['\u00C2\u00B7', '\u00B7'],
  ['\u00C2\u00A0', ' '],
  ['\u00C3\u00A2\u00E2\u201A\u00AC\u00E2\u20AC\u009D', '\u2014'],
  ['\u00C3\u201A\u00C2\u00B7', '\u00B7'],
];

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

let changed = 0;
for (const file of walk('src')) {
  const original = fs.readFileSync(file, 'utf8');
  let text = original;
  for (const [from, to] of replacements) {
    text = text.split(from).join(to);
  }
  if (text !== original) {
    fs.writeFileSync(file, text, 'utf8');
    changed++;
    console.log('cleaned', file);
  }
}
console.log('files cleaned:', changed);
