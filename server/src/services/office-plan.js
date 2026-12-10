import { posix } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import yauzl from 'yauzl';
import { bad } from '../util.js';

const XML_LIMIT = 3 * 1024 * 1024;
const ZIP_LIMIT = 12 * 1024 * 1024;
const XML_FILES = /^(word\/document\.xml|xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|styles\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml))$/i;

function unpack(buffer) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(buffer, { lazyEntries: true, strictFileNames: true }, (error, zip) => {
      if (error) { reject(bad('Не удалось открыть документ Office')); return; }
      const files = new Map();
      let total = 0;
      const fail = (message = 'Повреждённый документ Office') => { zip.close(); reject(bad(message)); };
      if (zip.entryCount > 1000) { fail('В документе слишком много вложенных частей'); return; }
      zip.on('error', () => fail());
      zip.on('end', () => resolve(files));
      zip.on('entry', (entry) => {
        if (!XML_FILES.test(entry.fileName)) { zip.readEntry(); return; }
        total += entry.uncompressedSize;
        if (files.has(entry.fileName) || entry.uncompressedSize > XML_LIMIT || total > ZIP_LIMIT) {
          fail('Таблица или текст документа превышает допустимый объём');
          return;
        }
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) { fail(); return; }
          const parts = [];
          stream.on('error', () => fail());
          stream.on('data', (part) => parts.push(part));
          stream.on('end', () => {
            files.set(entry.fileName, Buffer.concat(parts).toString('utf8'));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  });
}

const descendants = (node, name) => node ? Array.from(node.getElementsByTagNameNS('*', name)) : [];
const childElements = (node) => Array.from(node?.childNodes || []).filter((child) => child.nodeType === 1);
const nodeValue = (node, name) => descendants(node, name)[0]?.textContent || '';
const attr = (node, name) => Array.from(node?.attributes || []).find((a) => a.localName === name)?.value || '';
const clean = (value) => String(value ?? '').replaceAll('\u00a0', ' ').trim();
const normalize = (str) => clean(str).toLowerCase().replaceAll('ё', 'е').replaceAll('_', ' ');

function xml(files, name) {
  const value = files.get(name);
  if (!value) return null;
  if (/<\s*!DOCTYPE/i.test(value)) throw bad('Недопустимое объявление XML в документе');
  try {
    return new DOMParser({ onError(level, message) { if (level !== 'warning') throw new Error(message); } })
      .parseFromString(value, 'application/xml');
  } catch { throw bad('Не удалось прочитать структуру документа Office'); }
}

function cellPosition(ref) {
  const match = /^([A-Z]{1,3})(\d+)$/.exec(ref);
  if (!match) return null;
  const col = [...match[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  return { col: col - 1, row: Number(match[2]) };
}

const DATE_FORMATS = new Set([14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58]);

function xlsxRows(files, doc, sheet) {
  const strings = descendants(xml(files, 'xl/sharedStrings.xml'), 'si')
    .map((node) => descendants(node, 't').map((t) => t.textContent).join(''));
  const styles = xml(files, 'xl/styles.xml');
  const formats = new Map(descendants(styles, 'numFmt').map((n) => [attr(n, 'numFmtId'), attr(n, 'formatCode')]));
  const dateStyles = childElements(descendants(styles, 'cellXfs')[0]).map((n) => {
    const id = attr(n, 'numFmtId');
    const tokens = (formats.get(id) || '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
    return DATE_FORMATS.has(Number(id)) || /[dDyY]/.test(tokens);
  });
  const epoch = ['1', 'true'].includes(attr(descendants(doc, 'workbookPr')[0], 'date1904'))
    ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const rows = new Map();
  const sheetRows = descendants(sheet, 'row').filter((row) => descendants(row, 'c').some((cell) => nodeValue(cell, 'v') || nodeValue(cell, 't')));
  if (sheetRows.length > 1500) throw bad('Выберите лист с количеством заполненных строк до 1500');
  for (const entry of sheetRows) {
    const line = Number(attr(entry, 'r'));
    if (!line) continue;
    const row = [];
    for (const cell of descendants(entry, 'c')) {
      const address = cellPosition(attr(cell, 'r'));
      if (!address || address.col >= 64) continue;
      const raw = nodeValue(cell, 'v');
      const type = attr(cell, 't');
      let value = raw;
      if (type === 's') value = strings[Number(raw)] || '';
      if (type === 'inlineStr') value = descendants(cell, 't').map((node) => node.textContent).join('');
      if ((type === 'n' || !type) && raw && dateStyles[Number(attr(cell, 's'))] && Number(raw) > 0 && Number(raw) < 100000) {
        const serial = Number(raw);
        const adjustment = epoch === Date.UTC(1899, 11, 30) && serial < 60 ? 1 : 0;
        value = new Date(epoch + (Math.floor(serial) + adjustment) * 86400000).toISOString().slice(0, 10);
      }
      row[address.col] = clean(value);
    }
    rows.set(line, row);
  }
  for (const merged of descendants(sheet, 'mergeCell')) {
    const [first, last] = attr(merged, 'ref').split(':').map(cellPosition);
    if (!first || !last || first.col !== last.col || !rows.get(first.row)?.[first.col]) continue;
    for (const [line, row] of rows) {
      if (line > first.row && line <= last.row && !row[first.col]) row[first.col] = rows.get(first.row)[first.col];
    }
  }
  return [...rows].map(([line, cells]) => ({ line, cells }));
}

function readWorkbook(files, requested) {
  const book = xml(files, 'xl/workbook.xml');
  const rels = descendants(xml(files, 'xl/_rels/workbook.xml.rels'), 'Relationship')
    .filter((n) => attr(n, 'Type').endsWith('/worksheet') && attr(n, 'TargetMode') !== 'External');
  const paths = new Map(rels.map((rel) => {
    const target = attr(rel, 'Target');
    return [attr(rel, 'Id'), target.startsWith('/') ? posix.normalize(target.slice(1)) : posix.join('xl', target)];
  }));
  const sheets = descendants(book, 'sheet').map((item) => ({ name: attr(item, 'name'), path: paths.get(attr(item, 'id')) }))
    .filter((item) => item.name && item.path?.startsWith('xl/worksheets/') && files.has(item.path));
  if (!sheets.length) throw bad('Листы Excel не найдены');
  const selected = requested
    ? sheets.find((item) => item.name === requested)
    : sheets.find((item) => /план\s*20\d{2}(?:\s*[-–—]\s*20\d{2})?/u.test(normalize(item.name)))
      ?? sheets.find((item) => normalize(item.name).includes('план')) ?? sheets[0];
  if (!selected) throw bad('Указанный лист не найден');
  const rows = xlsxRows(files, book, xml(files, selected.path));
  return { sheet: selected.name, sheets: sheets.map((item) => item.name), tables: [rows], paragraphs: [] };
}

const paragraphText = (node) => descendants(node, 't').map((piece) => piece.textContent).join('');

function readWord(files) {
  const body = descendants(xml(files, 'word/document.xml'), 'body')[0];
  if (!body) throw bad('Текст Word не найден');
  const tables = [];
  const paragraphs = [];
  let section = '';
  for (const element of childElements(body)) {
    if (element.localName === 'tbl') {
      const rows = childElements(element).filter((node) => node.localName === 'tr').map((row, i) => ({
        line: `${tables.length + 1}.${i + 1}`,
        cells: childElements(row).filter((node) => node.localName === 'tc')
          .map((cell) => descendants(cell, 'p').map(paragraphText).map(clean).filter(Boolean).join('\n')),
      }));
      if (rows.length) tables.push({ rows, section });
    } else if (element.localName === 'p') {
      const text = clean(paragraphText(element));
      const heading = /^(?:heading|заголовок)([1-8])$/iu.exec(attr(descendants(element, 'pStyle')[0], 'val'))?.[1];
      if (text) {
        if (heading) section = `paragraph-${paragraphs.length + 1}`;
        paragraphs.push({ text, level: Number(heading) || 0, listed: !!descendants(element, 'numPr').length });
      }
    }
  }
  return { sheet: '', sheets: [], tables, paragraphs };
}

export async function readOfficePlan(buffer, ext, sheet) {
  const files = await unpack(buffer);
  if (ext === '.docx') return readWord(files);
  const result = readWorkbook(files, sheet);
  return { ...result, tables: result.tables.map((rows) => ({ rows, section: '' })) };
}
