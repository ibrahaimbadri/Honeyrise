import fs from 'node:fs';
import path from 'node:path';

const CP1252 = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡',
  0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž', 0x91: '‘',
  0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜',
  0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

const charToByte = new Map();
for (const [byte, char] of Object.entries(CP1252)) charToByte.set(char, Number(byte));
for (let byte = 0x80; byte <= 0x9f; byte++) {
  if (!(byte in CP1252)) charToByte.set(String.fromCharCode(byte), byte);
}
for (let byte = 0xa0; byte <= 0xff; byte++) charToByte.set(String.fromCharCode(byte), byte);
for (let byte = 0x00; byte < 0x80; byte++) charToByte.set(String.fromCharCode(byte), byte);

const score = (text) => (text.match(/Ã|Â|â€|ï»¿/g) || []).length;

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx|css)$/.test(entry.name)) out.push(full);
  }
  return out;
}

let repaired = 0;

for (const file of walk('src')) {
  let current = fs.readFileSync(file, 'utf8');
  let markers = score(current);
  if (markers === 0) continue;

  let passes = 0;
  // Triple-encoded files need more than one pass; undo while it keeps helping.
  while (markers > 0 && passes < 4) {
    const cleaned = current.replace(/^\uFEFF/, '').replace(/\uFEFF/g, '');
    const bytes = [];
    let mappable = true;
    for (const char of cleaned) {
      const byte = charToByte.get(char);
      if (byte === undefined) {
        mappable = false;
        break;
      }
      bytes.push(byte);
    }
    if (!mappable) break;

    const candidate = new TextDecoder('utf-8').decode(Uint8Array.from(bytes));
    const after = score(candidate);
    if (candidate.includes('\uFFFD') || after >= markers) break;

    current = candidate;
    markers = after;
    passes++;
  }

  if (passes > 0) {
    fs.writeFileSync(file, current, 'utf8');
    repaired++;
    console.log(`repaired ${file} (${passes} pass)`);
  }
}

console.log('repaired files:', repaired);
