import { getOrg } from './org.ts';
/**
 * Reading and writing tables as CSV, Excel and PDF, in the browser. The libraries load only when a
 * file is actually read or written, so ordinary screens stay small.
 *
 * Every file read here is checked again by the server; nothing in it is trusted.
 */

export type CellValue = string | number | boolean | null | undefined;
export type TableFormat = 'xlsx' | 'csv' | 'pdf';

export const MAX_SHEET_BYTES = 2 * 1024 * 1024;
export const MAX_SHEET_ROWS = 1000;

export class SheetError extends Error {}

/** Splits CSV text into rows, with quoted fields ("a, b" and "say ""hi"""). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i]!;
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ''));
}

/** Reads the first sheet of an .xlsx file or a .csv file as rows of cells. */
export async function readTable(file: File): Promise<CellValue[][]> {
  if (file.size > MAX_SHEET_BYTES) throw new SheetError('The file is larger than 2 MB. Split it into smaller files.');
  const name = file.name.toLowerCase();
  let rows: CellValue[][];
  if (name.endsWith('.csv')) {
    rows = parseCsv(await file.text());
  } else if (name.endsWith('.xlsx')) {
    const { readSheet } = await import('read-excel-file/browser');
    try {
      rows = (await readSheet(file)).map((r) => r.map((c) => (c instanceof Date ? c.toISOString() : c)));
    } catch {
      throw new SheetError('This file could not be read as an Excel workbook (.xlsx). Save it again from Excel, or use CSV.');
    }
  } else {
    throw new SheetError('Choose an Excel (.xlsx) or CSV (.csv) file.');
  }
  if (rows.length > MAX_SHEET_ROWS + 1) throw new SheetError(`A file can hold at most ${MAX_SHEET_ROWS} rows. Split it into smaller files.`);
  return rows;
}

/** Turns rows into objects keyed by the header row (case and spaces ignored). */
export function rowsToObjects(rows: CellValue[][]): Record<string, CellValue>[] {
  const [head, ...body] = rows;
  if (!head) return [];
  const keys = head.map((h) => String(h ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ''));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, r[i] ?? null])));
}

/**
 * A spreadsheet program treats a cell starting with = + - @ as a formula. Text from devices and
 * users is written with a leading apostrophe so it can never run as one.
 */
export function safeCsvCell(v: CellValue): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function save(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export interface TableDoc {
  /** File name without the extension. */
  fileName: string;
  title: string;
  /** Lines under the title in a PDF, such as the period and filters. */
  subtitle?: string[];
  head: string[];
  rows: CellValue[][];
  /** Name of the first table when there are more. */
  firstTitle?: string;
  /** Further tables: more sheets in Excel, more tables in a PDF. */
  more?: { title: string; head: string[]; rows: CellValue[][] }[];
}

export async function downloadTable(doc: TableDoc, format: TableFormat): Promise<void> {
  if (format === 'csv') {
    const text = [doc.head, ...doc.rows].map((r) => r.map(safeCsvCell).join(',')).join('\r\n');
    save(new Blob(['﻿', text], { type: 'text/csv;charset=utf-8' }), `${doc.fileName}.csv`);
    return;
  }
  if (format === 'xlsx') {
    const { default: writeXlsxFile } = await import('write-excel-file/browser');
    const cell = (v: CellValue) => (v === null || v === undefined || v === '' ? null
      : typeof v === 'number' ? { value: v, type: Number }
        : typeof v === 'boolean' ? { value: v ? 'Yes' : 'No', type: String } : { value: String(v), type: String });
    const tables = [{ title: doc.firstTitle ?? doc.title, head: doc.head, rows: doc.rows }, ...(doc.more ?? [])];
    const blob = await writeXlsxFile(tables.map((x) => ({
      data: [x.head.map((h) => ({ value: h, type: String, fontWeight: 'bold' as const })), ...x.rows.map((r) => r.map(cell))],
      sheet: x.title.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31),
      columns: x.head.map((h, i) => ({ width: Math.min(40, Math.max(h.length, ...x.rows.slice(0, 200).map((r) => String(r[i] ?? '').length)) + 2) })),
    })) as never).toBlob();
    save(blob, `${doc.fileName}.xlsx`);
    return;
  }
  const { jsPDF } = await import('jspdf');
  const { autoTable } = await import('jspdf-autotable');
  const pdf = new jsPDF({ orientation: Math.max(doc.head.length, ...(doc.more ?? []).map((x) => x.head.length)) > 6 ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const middle = pdf.internal.pageSize.getWidth() / 2;
  pdf.setTextColor(40, 40, 40);
  pdf.setFontSize(20);
  pdf.text(doc.title, middle, 48, { align: 'center' });
  pdf.setFontSize(10);
  pdf.setTextColor(95, 95, 95);
  let y = 68;
  const width = pdf.internal.pageSize.getWidth() - 80;
  for (const line of doc.subtitle ?? []) for (const part of pdf.splitTextToSize(line, width) as string[]) { pdf.text(part, middle, y, { align: 'center' }); y += 14; }
  const tables = [{ title: doc.more?.length ? doc.firstTitle ?? '' : '', head: doc.head, rows: doc.rows }, ...(doc.more ?? [])];
  for (const x of tables) {
    if (x.title) {
      if (y > pdf.internal.pageSize.getHeight() - 90) { pdf.addPage(); y = 40; }
      pdf.setFontSize(15);
      pdf.setTextColor(40, 40, 40);
      pdf.text(x.title, 40, y + 20);
      y += 26;
    }
    autoTable(pdf, {
    head: [x.head], body: x.rows.map((r) => r.map((v) => (v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : String(v)))),
    startY: y + 4, styles: { fontSize: x.head.length > 4 ? 8 : 10, cellPadding: x.head.length > 4 ? 4 : 6, textColor: 70 }, headStyles: { fillColor: [42, 98, 222], textColor: 255 }, alternateRowStyles: { fillColor: [246, 247, 249] },
    margin: { bottom: 36 },
    });
    y = ((pdf as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y) + 14;
  }
  const n = pdf.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    pdf.setPage(i);
    pdf.setFontSize(8);
    pdf.text(`${getOrg().name} · ${doc.title} · page ${i} of ${n}`, 40, pdf.internal.pageSize.getHeight() - 20);
  }
  save(pdf.output('blob'), `${doc.fileName}.pdf`);
}
