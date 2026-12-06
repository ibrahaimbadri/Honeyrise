/**
 * Book import for the reader.
 *
 * EPUB is a ZIP of XHTML. The previous implementation decoded the ZIP bytes as
 * UTF-8 and regexed for <p>, which of course produced nothing (deflate data is
 * not text) and then silently substituted the file *name* as the book.
 *
 * This version reads the ZIP central directory and inflates entries with the
 * platform DecompressionStream('deflate-raw'), then follows the OPF spine.
 * It supports uncompressed ("stored") entries too.
 */

import type { EInkDocument } from '../data/einkLibrary.ts';

const STORAGE_CUSTOM_BOOKS_KEY = 'somna_custom_books_v1';
const MAX_TEXT_CHARS = 2_000_000;
const MAX_STORED_JSON_BYTES = 3_500_000;

export const SAMPLE_CUSTOM_BOOK: EInkDocument = {
  id: 'custom-book',
  modeLabel: 'Mode D: Imported library',
  title: 'Walden: Solitude and Twilight',
  subtitle: 'Henry David Thoreau · selected Walden excerpts',
  authorNote: 'Public-domain text · melatonin-safe dark reader',
  pages: [
    [
      'This is a delicious evening, when the whole body is one sense, and imbibes delight through every pore. I go and come with a strange liberty in Nature, a part of herself. As I walk along the stony shore of the pond in my shirt-sleeves, though it is cool as well as cloudy and windy, and I see nothing to attract me, all the elements are unusually congenial to me.',
      'The bullfrogs trump to usher in the night, and the note of the whippoorwill is borne on the rippling wind from over the woods. Sympathy with the fluttering alder and poplar leaves almost takes away my breath; yet, like the lake, my serenity is rippled but not ruffled.',
    ],
    [
      'These small waves raised by the evening breeze are as remote from storm as the smooth reflecting surface. Though it is now dark, the wind still blows and roars in the wood, the waves still dash, and some creatures lull the rest with their notes. The repose is never complete.',
      'The wildest animals do not repose, but seek their prey now; the fox, and skunk, and rabbit, now roam the fields and woods without fear. They are Nature’s watchmen — links which connect the days of animated life.',
    ],
  ],
};

/* ------------------------------------------------------------------ */
/* Minimal ZIP reader                                                  */
/* ------------------------------------------------------------------ */

interface ZipEntry {
  name: string;
  compression: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function findEndOfCentralDirectory(bytes: Uint8Array): number {
  // EOCD signature 0x06054b50, scanned backwards (comment may follow).
  const maxComment = 0xffff;
  const start = Math.max(0, bytes.length - 22 - maxComment);
  for (let offset = bytes.length - 22; offset >= start; offset--) {
    if (
      bytes[offset] === 0x50 &&
      bytes[offset + 1] === 0x4b &&
      bytes[offset + 2] === 0x05 &&
      bytes[offset + 3] === 0x06
    ) {
      return offset;
    }
  }
  return -1;
}

function readZipEntries(bytes: Uint8Array): ZipEntry[] {
  const eocd = findEndOfCentralDirectory(bytes);
  if (eocd < 0) throw new Error('This file is not a valid EPUB (no ZIP directory found).');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const entryCount = view.getUint16(eocd + 10, true);
  const directoryOffset = view.getUint32(eocd + 16, true);

  const entries: ZipEntry[] = [];
  let pointer = directoryOffset;

  for (let index = 0; index < entryCount; index++) {
    if (view.getUint32(pointer, true) !== 0x02014b50) break;

    const compression = view.getUint16(pointer + 10, true);
    const compressedSize = view.getUint32(pointer + 20, true);
    const nameLength = view.getUint16(pointer + 28, true);
    const extraLength = view.getUint16(pointer + 30, true);
    const commentLength = view.getUint16(pointer + 32, true);
    const localHeaderOffset = view.getUint32(pointer + 42, true);

    const nameBytes = bytes.subarray(pointer + 46, pointer + 46 + nameLength);
    const name = new TextDecoder('utf-8').decode(nameBytes);

    entries.push({ name, compression, compressedSize, localHeaderOffset });
    pointer += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error(
      'This device’s WebView is too old to unpack EPUB files. Import a .txt or .md file instead.'
    );
  }
  const buffer = data.buffer.slice(
    data.byteOffset,
    data.byteOffset + data.byteLength
  ) as ArrayBuffer;
  const stream = new Blob([buffer]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const inflated = await new Response(stream).arrayBuffer();
  return new Uint8Array(inflated);
}

async function readZipFile(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localHeaderOffset;

  if (view.getUint32(local, true) !== 0x04034b50) {
    throw new Error('Damaged EPUB entry header.');
  }

  const nameLength = view.getUint16(local + 26, true);
  const extraLength = view.getUint16(local + 28, true);
  const dataStart = local + 30 + nameLength + extraLength;
  const raw = bytes.subarray(dataStart, dataStart + entry.compressedSize);

  if (entry.compression === 0) {
    return new TextDecoder('utf-8').decode(raw);
  }
  if (entry.compression !== 8) {
    throw new Error('Unsupported compression inside this EPUB.');
  }
  const inflated = await inflateRaw(raw);
  return new TextDecoder('utf-8').decode(inflated);
}

/* ------------------------------------------------------------------ */
/* EPUB spine extraction                                               */
/* ------------------------------------------------------------------ */

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<\/(p|div|h[1-6]|li|br|section|blockquote)>/gi, '\n\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function resolvePath(baseDir: string, href: string): string {
  const clean = decodeURIComponent(href.split('#')[0]);
  if (clean.startsWith('/')) return clean.slice(1);
  const stack = baseDir.split('/').filter(Boolean);
  clean.split('/').forEach((segment) => {
    if (segment === '..') stack.pop();
    else if (segment !== '.' && segment !== '') stack.push(segment);
  });
  return stack.join('/');
}

async function extractEpubText(bytes: Uint8Array): Promise<{ title: string | null; author: string | null; text: string }> {
  const entries = readZipEntries(bytes);
  const byName = new Map(entries.map((entry) => [entry.name, entry]));

  const containerEntry =
    byName.get('META-INF/container.xml') ??
    entries.find((entry) => entry.name.toLowerCase().endsWith('container.xml'));
  if (!containerEntry) throw new Error('This EPUB is missing META-INF/container.xml.');

  const containerXml = await readZipFile(bytes, containerEntry);
  const rootMatch = containerXml.match(/full-path\s*=\s*"([^"]+)"/i);
  const opfPath = rootMatch?.[1];
  if (!opfPath) throw new Error('This EPUB does not declare a package document.');

  const opfEntry = byName.get(opfPath);
  if (!opfEntry) throw new Error('The EPUB package document is missing.');

  const opfXml = await readZipFile(bytes, opfEntry);
  const opfDir = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/')) : '';

  const titleMatch = opfXml.match(/<dc:title[^>]*>([\s\S]*?)<\/dc:title>/i);
  const authorMatch = opfXml.match(/<dc:creator[^>]*>([\s\S]*?)<\/dc:creator>/i);

  const manifest = new Map<string, string>();
  const itemRegex = /<item\b[^>]*>/gi;
  let itemMatch: RegExpExecArray | null;
  while ((itemMatch = itemRegex.exec(opfXml)) !== null) {
    const tag = itemMatch[0];
    const id = tag.match(/\bid\s*=\s*"([^"]+)"/i)?.[1];
    const href = tag.match(/\bhref\s*=\s*"([^"]+)"/i)?.[1];
    if (id && href) manifest.set(id, resolvePath(opfDir, href));
  }

  const spineIds: string[] = [];
  const spineSection = opfXml.match(/<spine\b[\s\S]*?<\/spine>/i)?.[0] ?? '';
  const itemRefRegex = /<itemref\b[^>]*>/gi;
  let refMatch: RegExpExecArray | null;
  while ((refMatch = itemRefRegex.exec(spineSection)) !== null) {
    const idref = refMatch[0].match(/\bidref\s*=\s*"([^"]+)"/i)?.[1];
    if (idref) spineIds.push(idref);
  }

  const chapters: string[] = [];
  for (const idref of spineIds) {
    const path = manifest.get(idref);
    if (!path) continue;
    const entry = byName.get(path);
    if (!entry) continue;
    const html = await readZipFile(bytes, entry);
    const text = stripHtmlToText(html);
    if (text.length > 0) chapters.push(text);
    if (chapters.join('\n\n').length > MAX_TEXT_CHARS) break;
  }

  const text = chapters.join('\n\n').slice(0, MAX_TEXT_CHARS);
  return {
    title: titleMatch ? stripHtmlToText(titleMatch[1]) : null,
    author: authorMatch ? stripHtmlToText(authorMatch[1]) : null,
    text,
  };
}

/* ------------------------------------------------------------------ */
/* Public API                                                          */
/* ------------------------------------------------------------------ */

export function parseTextToEInkDocument(fileName: string, rawText: string): EInkDocument {
  const title = fileName
    .replace(/\.[^.]+$/, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\b\w/g, (character) => character.toUpperCase());

  const paragraphs = rawText
    .split(/\r?\n\s*\r?\n/)
    .map((paragraph) => paragraph.replace(/\s+/g, ' ').trim())
    .filter((paragraph) => paragraph.length > 0);

  const pages: string[][] = [];
  let current: string[] = [];
  let currentWords = 0;

  const flush = () => {
    if (current.length > 0) {
      pages.push(current);
      current = [];
      currentWords = 0;
    }
  };

  paragraphs.forEach((paragraph) => {
    const words = paragraph.split(' ').filter(Boolean).length;
    if (current.length > 0 && (currentWords + words > 220 || current.length >= 3)) flush();
    current.push(paragraph);
    currentWords += words;
  });
  flush();

  const safePages = pages.length > 0 ? pages : [['This document contained no readable text.']];

  return {
    id: 'custom-book',
    modeLabel: 'Mode D: Imported library',
    title: title || 'Imported document',
    subtitle: `${safePages.length} page${safePages.length === 1 ? '' : 's'} · from ${fileName}`,
    authorNote: 'Imported text · melatonin-safe dark reader',
    pages: safePages,
  };
}

export async function parseBookFile(file: File): Promise<EInkDocument> {
  const name = file.name.toLowerCase();

  if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.markdown')) {
    const text = await file.text();
    if (text.trim().length < 20) throw new Error('That text file appears to be empty.');
    return parseTextToEInkDocument(file.name, text);
  }

  if (name.endsWith('.epub')) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const { title, author, text } = await extractEpubText(bytes);
    if (text.length < 50) {
      throw new Error('No readable chapters were found in that EPUB.');
    }
    const document = parseTextToEInkDocument(title || file.name, text);
    return {
      ...document,
      title: title || document.title,
      subtitle: `${document.pages.length} pages${author ? ` · ${author}` : ''}`,
      authorNote: author ? `${author} · imported EPUB` : 'Imported EPUB',
    };
  }

  if (name.endsWith('.pdf') || name.endsWith('.mobi') || name.endsWith('.azw3')) {
    throw new Error('PDF and MOBI are not supported. Convert to EPUB or plain text first.');
  }

  throw new Error('Unsupported file type. Choose a .txt, .md or .epub file.');
}

export function getStoredCustomBook(): EInkDocument {
  try {
    const raw = localStorage.getItem(STORAGE_CUSTOM_BOOKS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as EInkDocument;
      if (parsed && Array.isArray(parsed.pages) && parsed.pages.length > 0) return parsed;
    }
  } catch {
    /* fall through to the built-in sample */
  }
  return SAMPLE_CUSTOM_BOOK;
}

export function saveStoredCustomBook(document: EInkDocument): void {
  const serialised = JSON.stringify(document);
  if (serialised.length > MAX_STORED_JSON_BYTES) {
    throw new Error(
      'That book is too large to keep on the device (over ~3.5 MB of text). Try a shorter book.'
    );
  }
  localStorage.setItem(STORAGE_CUSTOM_BOOKS_KEY, serialised);
}

export function clearStoredCustomBook(): void {
  try {
    localStorage.removeItem(STORAGE_CUSTOM_BOOKS_KEY);
  } catch {
    /* ignore */
  }
}
