import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { AttendanceReportData } from '@/features/employees/utils/profileViewModel';
import { formatDateTime, formatDuration } from '@/utils/date';
import { triggerBlobDownload } from './csv';

const BRAND_PRIMARY: [number, number, number] = [91, 63, 214]; // TeamAttend #5B3FD6
const BRAND_DEEP: [number, number, number] = [62, 40, 158];
const TEXT_DARK: [number, number, number] = [24, 24, 48];
const TEXT_MUTED: [number, number, number] = [98, 102, 128];
const BORDER_LIGHT: [number, number, number] = [226, 222, 244];
const SURFACE_SOFT: [number, number, number] = [248, 246, 254];
const TONE_GREEN: [number, number, number] = [19, 115, 51];
const TONE_AMBER: [number, number, number] = [166, 99, 0];
const TONE_RED: [number, number, number] = [180, 35, 39];

const PAGE_MARGIN_X = 36;
const PAGE_MARGIN_BOTTOM = 42;

const fmtDays = (n: number): string => {
  const clean = Math.round(n * 100) / 100;
  if (Object.is(clean, -0)) return '0';
  return Number.isInteger(clean) ? String(clean) : String(clean);
};

/**
 * Generates an A4 portrait PDF document for an employee attendance report using
 * the already-installed `jspdf` and `jspdf-autotable` libraries.
 *
 * Never calls `window.print()`. Always returns a `jsPDF` instance whose
 * `output('blob')` produces a real downloadable `application/pdf` Blob.
 */
export function buildEmployeeAttendancePdfDoc(report: AttendanceReportData): jsPDF {
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'pt',
    format: 'a4',
    compress: true,
  });

  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const contentWidth = pageWidth - PAGE_MARGIN_X * 2;
  const periodLabel = report.periodLabel ?? report.monthLabel;
  const generatedLabel = report.generatedAtLabel ?? `${formatDateTime(new Date())} IST`;
  const pdfFilename = `${report.filenameBase}.pdf`;

  // Top branded header banner
  const headerHeight = 68;
  doc.setFillColor(...BRAND_PRIMARY);
  doc.rect(0, 0, pageWidth, headerHeight, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('TEAMATTEND', PAGE_MARGIN_X, 24);

  doc.setFontSize(17);
  doc.text('Attendance Report', PAGE_MARGIN_X, 46);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(periodLabel, pageWidth - PAGE_MARGIN_X, 30, { align: 'right' });
  doc.setFontSize(8);
  doc.setTextColor(232, 226, 255);
  doc.text(`Generated ${generatedLabel}`, pageWidth - PAGE_MARGIN_X, 46, { align: 'right' });

  // Employee metadata card
  let cursorY = headerHeight + 16;
  doc.setFillColor(...SURFACE_SOFT);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.setLineWidth(0.75);
  doc.roundedRect(PAGE_MARGIN_X, cursorY, contentWidth, 42, 6, 6, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(...TEXT_MUTED);
  doc.text('EMPLOYEE', PAGE_MARGIN_X + 12, cursorY + 15);
  doc.text('EMPLOYEE ID', PAGE_MARGIN_X + 200, cursorY + 15);
  doc.text('REPORTING PERIOD', PAGE_MARGIN_X + 310, cursorY + 15);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(...TEXT_DARK);
  doc.text(report.employeeName || 'Employee', PAGE_MARGIN_X + 12, cursorY + 30);
  doc.text(report.employeeId || '—', PAGE_MARGIN_X + 200, cursorY + 30);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(periodLabel, PAGE_MARGIN_X + 310, cursorY + 30);

  // Summary cards (4 columns x 2 rows)
  cursorY += 54;
  const cards: Array<{ label: string; value: string; accent: [number, number, number] }> = [
    { label: 'Present', value: fmtDays(report.totals.presentDays), accent: TONE_GREEN },
    { label: 'Late days', value: String(report.totals.lateDays), accent: TONE_AMBER },
    { label: 'Absent', value: fmtDays(report.totals.absentDays), accent: TONE_RED },
    { label: 'Paid leave', value: `${fmtDays(report.totals.leaveDays)}d`, accent: BRAND_PRIMARY },
    { label: 'LOP', value: `${fmtDays(report.totals.lopDays)}d`, accent: TONE_RED },
    { label: 'Sandwich', value: `${fmtDays(report.totals.sandwichDays)}d`, accent: TONE_AMBER },
    { label: 'Late mins', value: `${report.totals.totalLateMinutes}m`, accent: TEXT_DARK },
    { label: 'Worked', value: formatDuration(report.totals.totalWorkingMinutes), accent: BRAND_DEEP },
  ];

  const cols = 4;
  const cardGap = 8;
  const cardW = (contentWidth - cardGap * (cols - 1)) / cols;
  const cardH = 38;

  cards.forEach((card, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = PAGE_MARGIN_X + col * (cardW + cardGap);
    const y = cursorY + row * (cardH + cardGap);

    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.75);
    doc.roundedRect(x, y, cardW, cardH, 5, 5, 'FD');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(card.label.toUpperCase(), x + 9, y + 14);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.setTextColor(...card.accent);
    doc.text(card.value, x + 9, y + 30);
  });

  const tableStartY = cursorY + 2 * (cardH + cardGap) + 12;

  // Details section heading
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...TEXT_DARK);
  doc.text('Attendance details', PAGE_MARGIN_X, tableStartY - 4);

  const bodyRows =
    report.rows.length > 0
      ? report.rows.map((r) => [
          r.date,
          r.checkIn,
          r.checkOut,
          r.lateMinutes > 0 ? `${r.lateMinutes}m` : '—',
          r.status,
          r.leaveLop,
          r.sandwich,
        ])
      : [
          [
            {
              content: 'No attendance records found for the selected period.',
              colSpan: 7,
              styles: {
                halign: 'center' as const,
                fontStyle: 'italic' as const,
                textColor: TEXT_MUTED,
                cellPadding: 18,
              },
            },
          ],
        ];

  autoTable(doc, {
    startY: tableStartY + 4,
    margin: { left: PAGE_MARGIN_X, right: PAGE_MARGIN_X, top: 34, bottom: PAGE_MARGIN_BOTTOM },
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    head: [['Date', 'Check-in', 'Check-out', 'Late', 'Status', 'Leave / LOP', 'Sandwich']],
    body: bodyRows,
    foot: [
      [
        `Totals (${report.rows.length} ${report.rows.length === 1 ? 'day' : 'days'})`,
        `Present: ${fmtDays(report.totals.presentDays)}`,
        `Absent: ${fmtDays(report.totals.absentDays)}`,
        `${report.totals.totalLateMinutes}m`,
        `Late: ${report.totals.lateDays}`,
        `${fmtDays(report.totals.leaveDays)}d / ${fmtDays(report.totals.lopDays)}d LOP`,
        `${fmtDays(report.totals.sandwichDays)}d`,
      ],
    ],
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: { top: 5.5, right: 6, bottom: 5.5, left: 6 },
      textColor: TEXT_DARK,
      lineColor: BORDER_LIGHT,
      lineWidth: 0.4,
      overflow: 'linebreak',
      valign: 'middle',
    },
    headStyles: {
      fillColor: BRAND_PRIMARY,
      textColor: 255,
      fontStyle: 'bold',
      fontSize: 8,
      cellPadding: { top: 6.5, right: 6, bottom: 6.5, left: 6 },
    },
    footStyles: {
      fillColor: [241, 237, 255],
      textColor: BRAND_DEEP,
      fontStyle: 'bold',
      fontSize: 7.5,
      cellPadding: { top: 6, right: 6, bottom: 6, left: 6 },
    },
    alternateRowStyles: {
      fillColor: SURFACE_SOFT,
    },
    columnStyles: {
      0: { cellWidth: 68 },
      1: { cellWidth: 58 },
      2: { cellWidth: 58 },
      3: { cellWidth: 42, halign: 'right' },
      4: { cellWidth: 100 },
      5: { cellWidth: 96 },
      6: { cellWidth: 96 },
    },
    didParseCell(hook) {
      if (hook.section !== 'body') return;
      const text = String(hook.cell.raw ?? '');
      if (hook.column.index === 4) {
        if (/late/i.test(text)) hook.cell.styles.textColor = TONE_AMBER;
        else if (/absent/i.test(text)) hook.cell.styles.textColor = TONE_RED;
        else if (/present/i.test(text)) hook.cell.styles.textColor = TONE_GREEN;
      }
      if ((hook.column.index === 5 || hook.column.index === 6) && /lop/i.test(text)) {
        hook.cell.styles.textColor = TONE_RED;
      }
    },
  });

  // Consistent footer & page numbers across all generated pages (no blank extra pages).
  const totalPages = doc.getNumberOfPages();
  for (let page = 1; page <= totalPages; page += 1) {
    doc.setPage(page);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.5);
    doc.line(PAGE_MARGIN_X, pageHeight - 28, pageWidth - PAGE_MARGIN_X, pageHeight - 28);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...TEXT_MUTED);
    doc.text(`TeamAttend · ${pdfFilename} · Generated ${generatedLabel}`, PAGE_MARGIN_X, pageHeight - 15);
    doc.text(`Page ${page} of ${totalPages}`, pageWidth - PAGE_MARGIN_X, pageHeight - 15, { align: 'right' });
  }

  return doc;
}

/** Builds a real `application/pdf` Blob for the attendance report. */
export function buildEmployeeAttendancePdfBlob(report: AttendanceReportData): Blob {
  const doc = buildEmployeeAttendancePdfDoc(report);
  const blob = doc.output('blob');
  return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
}

/** Generates and immediately downloads the employee attendance PDF file. */
export function downloadEmployeeAttendancePdf(report: AttendanceReportData): string {
  const filename = `${report.filenameBase}.pdf`;
  const blob = buildEmployeeAttendancePdfBlob(report);
  triggerBlobDownload(blob, filename);
  return filename;
}
