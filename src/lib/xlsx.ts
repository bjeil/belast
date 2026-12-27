/**
 * Zero-dependency OOXML (.xlsx) writer med full UTF-8-støtte (æ, ø, å m.m.).
 * Bruker Shared Strings (`xl/sharedStrings.xml`) og ZIP STORE (metode 0) med
 * UTF-8-flagg (bit 11) for maksimal kompatibilitet i Google Sheets (Android/web),
 * Microsoft Excel (Windows/Mac/iOS/Android) og Apple Numbers.
 */

export type XlsxCellValue = string | number | boolean | null | undefined;

export interface XlsxSheet {
  name: string;
  rows: XlsxCellValue[][];
}

export const XLSX_MIME_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const XML_HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
// eslint-disable-next-line no-control-regex
const ILLEGAL_XML_CONTROL_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g;

const encoder = new TextEncoder();

function escapeXml(text: string): string {
  return text
    .replace(ILLEGAL_XML_CONTROL_RE, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(index: number): string {
  let n = index;
  let out = '';
  while (n >= 0) {
    out = String.fromCharCode((n % 26) + 65) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

function sanitizeSheetNames(sheets: XlsxSheet[]): string[] {
  const used = new Set<string>();
  return sheets.map((sheet, idx) => {
    const cleaned = sheet.name
      .replace(/[:\\/?*[\]]/g, ' ')
      .trim() || `Ark ${idx + 1}`;
    const base = cleaned.slice(0, 31).trim() || `Ark ${idx + 1}`;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate.toLowerCase())) {
      const tag = ` (${suffix++})`;
      candidate = `${base.slice(0, Math.max(1, 31 - tag.length)).trim()}${tag}`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

// ---------------------------------------------------------------------------
// CRC-32 (IEEE 802.3, polynom 0xEDB88320) & minimal ZIP STORE-skriver
// ---------------------------------------------------------------------------

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function createZip(entries: ZipEntry[]): Uint8Array<ArrayBuffer> {
  const encodedNames = entries.map((e) => encoder.encode(e.name));
  const crcs = entries.map((e) => crc32(e.data));

  let localTotal = 0;
  let centralTotal = 0;
  for (let i = 0; i < entries.length; i++) {
    localTotal += 30 + encodedNames[i].length + entries[i].data.length;
    centralTotal += 46 + encodedNames[i].length;
  }
  const totalSize = localTotal + centralTotal + 22;

  const buffer = new ArrayBuffer(totalSize);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);

  // Fast gyldig DOS-tid/dato (2026-01-01 00:00:00) for deterministiske filer
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  const utf8Flag = 0x0800; // Bit 11: filnavn i UTF-8

  const offsets: number[] = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i];
    const data = entries[i].data;
    const crc = crcs[i];
    offsets.push(offset);

    // Local file header
    view.setUint32(offset, 0x04034b50, true);
    view.setUint16(offset + 4, 20, true); // version needed (2.0)
    view.setUint16(offset + 6, utf8Flag, true);
    view.setUint16(offset + 8, 0, true); // compression: STORE (0)
    view.setUint16(offset + 10, dosTime, true);
    view.setUint16(offset + 12, dosDate, true);
    view.setUint32(offset + 14, crc, true);
    view.setUint32(offset + 18, data.length, true); // compressed size
    view.setUint32(offset + 22, data.length, true); // uncompressed size
    view.setUint16(offset + 26, nameBytes.length, true);
    view.setUint16(offset + 28, 0, true); // extra field length
    out.set(nameBytes, offset + 30);
    offset += 30 + nameBytes.length;

    out.set(data, offset);
    offset += data.length;
  }

  const centralOffset = offset;
  for (let i = 0; i < entries.length; i++) {
    const nameBytes = encodedNames[i];
    const data = entries[i].data;
    const crc = crcs[i];

    // Central directory file header
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true); // version made by
    view.setUint16(offset + 6, 20, true); // version needed
    view.setUint16(offset + 8, utf8Flag, true);
    view.setUint16(offset + 10, 0, true); // compression: STORE
    view.setUint16(offset + 12, dosTime, true);
    view.setUint16(offset + 14, dosDate, true);
    view.setUint32(offset + 16, crc, true);
    view.setUint32(offset + 20, data.length, true);
    view.setUint32(offset + 24, data.length, true);
    view.setUint16(offset + 28, nameBytes.length, true);
    view.setUint16(offset + 30, 0, true); // extra length
    view.setUint16(offset + 32, 0, true); // comment length
    view.setUint16(offset + 34, 0, true); // disk number
    view.setUint16(offset + 36, 0, true); // internal attrs
    view.setUint32(offset + 38, 0, true); // external attrs
    view.setUint32(offset + 42, offsets[i], true);
    out.set(nameBytes, offset + 46);
    offset += 46 + nameBytes.length;
  }

  const centralSize = offset - centralOffset;

  // End of central directory record
  view.setUint32(offset, 0x06054b50, true);
  view.setUint16(offset + 4, 0, true); // disk number
  view.setUint16(offset + 6, 0, true); // central dir disk
  view.setUint16(offset + 8, entries.length, true);
  view.setUint16(offset + 10, entries.length, true);
  view.setUint32(offset + 12, centralSize, true);
  view.setUint32(offset + 16, centralOffset, true);
  view.setUint16(offset + 20, 0, true); // comment length

  return out;
}

// ---------------------------------------------------------------------------
// OOXML-dokumentbygger
// ---------------------------------------------------------------------------

function buildStylesXml(): string {
  return (
    `${XML_HEADER}` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2">` +
    `<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>` +
    `<font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font>` +
    `</fonts>` +
    `<fills count="2">` +
    `<fill><patternFill patternType="none"/></fill>` +
    `<fill><patternFill patternType="gray125"/></fill>` +
    `</fills>` +
    `<borders count="1">` +
    `<border><left/><right/><top/><bottom/><diagonal/></border>` +
    `</borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2">` +
    `<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>` +
    `<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>` +
    `</cellXfs>` +
    `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>` +
    `</styleSheet>`
  );
}

/** Bygger en gyldig OOXML `.xlsx`-fil i minnet med UTF-8-enkodet XML og Shared Strings. */
export function buildXlsx(sheets: XlsxSheet[]): Uint8Array<ArrayBuffer> {
  const safeSheets = sheets.length > 0 ? sheets : [{ name: 'Ark 1', rows: [] }];
  const sheetNames = sanitizeSheetNames(safeSheets);

  const sharedStrings: string[] = [];
  const sharedStringIndex = new Map<string, number>();
  let totalStringRefs = 0;

  const internString = (raw: string): number => {
    totalStringRefs += 1;
    const sanitized = raw.replace(ILLEGAL_XML_CONTROL_RE, '');
    const existing = sharedStringIndex.get(sanitized);
    if (existing !== undefined) return existing;
    const next = sharedStrings.length;
    sharedStrings.push(sanitized);
    sharedStringIndex.set(sanitized, next);
    return next;
  };

  const sheetXmlFiles: ZipEntry[] = safeSheets.map((sheet, sheetIdx) => {
    let maxCol = 0;
    const colWidths: number[] = [];
    const rowXmls: string[] = [];

    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      const isHeader = r === 0;
      const cellsXml: string[] = [];

      for (let c = 0; c < row.length; c++) {
        const value = row[c];
        if (value === null || value === undefined || value === '') continue;

        if (c > maxCol) maxCol = c;
        const ref = `${colLetter(c)}${r + 1}`;
        const styleAttr = isHeader ? ' s="1"' : '';

        if (typeof value === 'number') {
          if (!Number.isFinite(value)) continue;
          const display = String(value);
          colWidths[c] = Math.max(colWidths[c] ?? 0, display.length);
          cellsXml.push(`<c r="${ref}"${styleAttr}><v>${display}</v></c>`);
        } else if (typeof value === 'boolean') {
          colWidths[c] = Math.max(colWidths[c] ?? 0, 5);
          cellsXml.push(`<c r="${ref}" t="b"${styleAttr}><v>${value ? 1 : 0}</v></c>`);
        } else {
          const idx = internString(value);
          const longestLine = value
            .split(/\r?\n/)
            .reduce((max, line) => Math.max(max, line.length), 0);
          colWidths[c] = Math.max(colWidths[c] ?? 0, longestLine);
          cellsXml.push(`<c r="${ref}" t="s"${styleAttr}><v>${idx}</v></c>`);
        }
      }

      if (cellsXml.length > 0) {
        rowXmls.push(`<row r="${r + 1}">${cellsXml.join('')}</row>`);
      }
    }

    const rowCount = Math.max(1, sheet.rows.length);
    const dimRef = `A1:${colLetter(maxCol)}${rowCount}`;

    let colsXml = '';
    if (colWidths.length > 0) {
      const cols: string[] = [];
      for (let c = 0; c < colWidths.length; c++) {
        const rawWidth = colWidths[c] ?? 8;
        const width = Math.min(42, Math.max(10, rawWidth + 2));
        cols.push(`<col min="${c + 1}" max="${c + 1}" width="${width}" customWidth="1"/>`);
      }
      colsXml = `<cols>${cols.join('')}</cols>`;
    }

    const xml =
      `${XML_HEADER}` +
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      `<dimension ref="${dimRef}"/>` +
      `<sheetViews><sheetView workbookViewId="0"/></sheetViews>` +
      `<sheetFormatPr defaultRowHeight="15"/>` +
      colsXml +
      `<sheetData>${rowXmls.join('')}</sheetData>` +
      `</worksheet>`;

    return {
      name: `xl/worksheets/sheet${sheetIdx + 1}.xml`,
      data: encoder.encode(xml)
    };
  });

  const sharedStringsXml =
    `${XML_HEADER}` +
    `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${totalStringRefs}" uniqueCount="${sharedStrings.length}">` +
    sharedStrings.map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`).join('') +
    `</sst>`;

  const workbookXml =
    `${XML_HEADER}` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ` +
    `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<sheets>` +
    sheetNames
      .map(
        (name, idx) =>
          `<sheet name="${escapeXml(name)}" sheetId="${idx + 1}" r:id="rId${idx + 1}"/>`
      )
      .join('') +
    `</sheets>` +
    `</workbook>`;

  const stylesRelId = `rId${safeSheets.length + 1}`;
  const stringsRelId = `rId${safeSheets.length + 2}`;

  const workbookRelsXml =
    `${XML_HEADER}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    safeSheets
      .map(
        (_, idx) =>
          `<Relationship Id="rId${idx + 1}" ` +
          `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" ` +
          `Target="worksheets/sheet${idx + 1}.xml"/>`
      )
      .join('') +
    `<Relationship Id="${stylesRelId}" ` +
    `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" ` +
    `Target="styles.xml"/>` +
    `<Relationship Id="${stringsRelId}" ` +
    `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" ` +
    `Target="sharedStrings.xml"/>` +
    `</Relationships>`;

  const rootRelsXml =
    `${XML_HEADER}` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" ` +
    `Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" ` +
    `Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const contentTypesXml =
    `${XML_HEADER}` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    safeSheets
      .map(
        (_, idx) =>
          `<Override PartName="/xl/worksheets/sheet${idx + 1}.xml" ` +
          `ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
      )
      .join('') +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>` +
    `</Types>`;

  const entries: ZipEntry[] = [
    { name: '[Content_Types].xml', data: encoder.encode(contentTypesXml) },
    { name: '_rels/.rels', data: encoder.encode(rootRelsXml) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbookXml) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRelsXml) },
    { name: 'xl/styles.xml', data: encoder.encode(buildStylesXml()) },
    { name: 'xl/sharedStrings.xml', data: encoder.encode(sharedStringsXml) },
    ...sheetXmlFiles
  ];

  return createZip(entries);
}
