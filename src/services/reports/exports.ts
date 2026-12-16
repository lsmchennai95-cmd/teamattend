import ExcelJS from 'exceljs';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface ExportColumn<T> {
  header: string;
  value: (row: T) => string | number | boolean | null | undefined;
  width?: number;
}

export interface ExportMeta {
  title: string;
  subtitle?: string;
  sheetName?: string;
  filename: string;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

/** Builds a clean Excel (.xlsx) workbook buffer and triggers download (or returns buffer in tests). */
export async function buildExcelBuffer<T>(
  rows: T[],
  columns: ExportColumn<T>[],
  meta: ExportMeta,
): Promise<ArrayBuffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'TeamAttend';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet((meta.sheetName ?? 'Report').slice(0, 31));
  sheet.addRow([meta.title]);
  if (meta.subtitle) sheet.addRow([meta.subtitle]);
  sheet.addRow([]);

  const headerRow = sheet.addRow(columns.map((c) => c.header));
  headerRow.font = { bold: true };
  columns.forEach((col, i) => {
    sheet.getColumn(i + 1).width = col.width ?? Math.max(col.header.length + 4, 16);
  });

  for (const row of rows) {
    sheet.addRow(
      columns.map((c) => {
        const v = c.value(row);
        return v === null || v === undefined ? '' : v;
      }),
    );
  }

  return (await workbook.xlsx.writeBuffer()) as ArrayBuffer;
}

export async function exportToExcel<T>(rows: T[], columns: ExportColumn<T>[], meta: ExportMeta): Promise<void> {
  const buffer = await buildExcelBuffer(rows, columns, meta);
  const file = meta.filename.endsWith('.xlsx') ? meta.filename : `${meta.filename}.xlsx`;
  triggerDownload(
    new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
    file,
  );
}

/** Builds a formatted landscape PDF report document. */
export function buildPdfDocument<T>(rows: T[], columns: ExportColumn<T>[], meta: ExportMeta): jsPDF {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFontSize(15);
  doc.text(meta.title, 40, 40);
  if (meta.subtitle) {
    doc.setFontSize(10);
    doc.setTextColor(91, 103, 132);
    doc.text(meta.subtitle, 40, 58);
  }

  autoTable(doc, {
    startY: meta.subtitle ? 74 : 58,
    head: [columns.map((c) => c.header)],
    body: rows.map((row) =>
      columns.map((c) => {
        const v = c.value(row);
        return v === null || v === undefined ? '—' : String(v);
      }),
    ),
    styles: { fontSize: 9, cellPadding: 5 },
    headStyles: { fillColor: [35, 71, 213], textColor: 255, fontStyle: 'bold' },
    alternateRowStyles: { fillColor: [244, 247, 253] },
  });

  return doc;
}

export function exportToPdf<T>(rows: T[], columns: ExportColumn<T>[], meta: ExportMeta): void {
  const doc = buildPdfDocument(rows, columns, meta);
  const file = meta.filename.endsWith('.pdf') ? meta.filename : `${meta.filename}.pdf`;
  doc.save(file);
}

function escapeCsvCell(value: string): string {
  // Guard against spreadsheet formula injection as well as quoting commas/quotes/newlines.
  const safe = /^[=+\-@]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsvContent<T>(rows: T[], columns: ExportColumn<T>[]): string {
  const header = columns.map((c) => escapeCsvCell(c.header)).join(',');
  const lines = rows.map((row) =>
    columns
      .map((c) => {
        const v = c.value(row);
        return escapeCsvCell(v === null || v === undefined ? '' : String(v));
      })
      .join(','),
  );
  return [header, ...lines].join('\r\n');
}

export function exportToCsv<T>(rows: T[], columns: ExportColumn<T>[], filename: string): void {
  const csv = buildCsvContent(rows, columns);
  const file = filename.endsWith('.csv') ? filename : `${filename}.csv`;
  triggerDownload(new Blob([csv], { type: 'text/csv;charset=utf-8;' }), file);
}
