export type CsvValue = string | number | boolean | null | undefined;

export interface CsvColumn<T> {
  header: string;
  value: (row: T) => CsvValue;
}

const escapeCell = (value: CsvValue): string => {
  const text = value === null || value === undefined ? '' : String(value);
  return `"${text.replace(/"/g, '""')}"`;
};

/** Builds RFC 4180 CSV with CRLF line endings (Excel-compatible). */
export function toCsv<T>(rows: T[], columns: CsvColumn<T>[]): string {
  const header = columns.map((c) => escapeCell(c.header)).join(',');
  const body = rows.map((row) => columns.map((c) => escapeCell(c.value(row))).join(','));
  return [header, ...body].join('\r\n');
}

/**
 * Triggers a direct browser file download from a Blob using a temporary object URL
 * and an anchor element with the `download` attribute. Revokes the URL after a
 * short delay so mobile browsers (Safari/iOS, Chrome) finish reading the Blob.
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
    window.setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 1500);
  } else {
    URL.revokeObjectURL(url);
  }
}

/** Triggers a browser download. A UTF-8 BOM makes Excel detect the encoding. */
export function downloadCsv(filename: string, csv: string): void {
  triggerBlobDownload(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }), filename);
}
