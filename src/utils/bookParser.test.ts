import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBookFile, parseTextToEInkDocument } from './bookParser.ts';

test('plain text is chunked into tap-to-turn pages', () => {
  const paragraph = 'The lake was still and the evening light moved slowly across the water. '.repeat(8);
  const raw = [paragraph, paragraph, paragraph, paragraph].join('\n\n');

  const document = parseTextToEInkDocument('lake_notes.txt', raw);
  assert.equal(document.id, 'custom-book');
  assert.equal(document.title, 'Lake Notes');
  assert.ok(document.pages.length >= 2);
  assert.ok(document.pages.every((page) => page.length <= 3));
});

test('an empty document still yields a readable page', () => {
  const document = parseTextToEInkDocument('empty.txt', '   ');
  assert.equal(document.pages.length, 1);
  assert.match(document.pages[0][0], /no readable text/i);
});

test('txt files are parsed through parseBookFile', async () => {
  const file = new File(['A short but valid paragraph for the reader to paginate properly.'.repeat(4)], 'notes.txt', {
    type: 'text/plain',
  });
  const document = await parseBookFile(file);
  assert.equal(document.title, 'Notes');
  assert.ok(document.pages.length >= 1);
});

test('unsupported formats are rejected with a useful message (no filename fallback)', async () => {
  const pdf = new File(['%PDF-1.7 not really'], 'book.pdf', { type: 'application/pdf' });
  await assert.rejects(() => parseBookFile(pdf), /not supported/i);
});

test('a corrupt epub is rejected instead of silently becoming its filename', async () => {
  const broken = new File(['this is definitely not a zip file'], 'novel.epub', {
    type: 'application/epub+zip',
  });
  await assert.rejects(() => parseBookFile(broken), /EPUB|ZIP/i);
});
