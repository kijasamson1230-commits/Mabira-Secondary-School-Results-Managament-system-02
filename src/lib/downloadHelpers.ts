import ExcelJS from 'exceljs';
import { toPng } from 'html-to-image';
import { jsPDF } from 'jspdf';

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function triggerDataUrlDownload(dataUrl: string, filename: string): void {
  const link = document.createElement('a');
  link.href = dataUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
}

export function sanitizeFilename(name: string): string {
  return name
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 120) || 'mabira_document';
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadCsv(
  headers: string[],
  rows: Array<Array<string | number | null | undefined>>,
  filename: string
): void {
  const lines = [
    headers.map(escapeCsvCell).join(','),
    ...rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const finalName = filename.toLowerCase().endsWith('.csv') ? filename : `${filename}.csv`;
  triggerBlobDownload(blob, sanitizeFilename(finalName));
}

export async function downloadExcelWorkbook(
  sheets: Array<{
    name: string;
    headers: string[];
    rows: Array<Array<string | number | null | undefined>>;
  }>,
  filename: string
): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Mabira Secondary School SRMS';
  wb.created = new Date();

  for (const sheet of sheets) {
    const cleanSheetName = sheet.name.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 31) || 'Sheet';
    const ws = wb.addWorksheet(cleanSheetName);
    const headerRow = ws.addRow(sheet.headers);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF064E3B' },
    };

    for (const r of sheet.rows) {
      ws.addRow(r.map((cell) => (cell === undefined || cell === null ? '' : cell)));
    }

    ws.columns.forEach((col) => {
      let maxLen = 14;
      col.eachCell?.({ includeEmpty: true }, (cell) => {
        const val = cell.value ? String(cell.value) : '';
        if (val.length + 3 > maxLen) maxLen = Math.min(val.length + 3, 42);
      });
      col.width = maxLen;
    });
  }

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const finalName = filename.toLowerCase().endsWith('.xlsx') ? filename : `${filename}.xlsx`;
  triggerBlobDownload(blob, sanitizeFilename(finalName));
}

async function captureElementPng(element: HTMLElement): Promise<{
  dataUrl: string;
  width: number;
  height: number;
}> {
  const scrollContainers = Array.from(element.querySelectorAll<HTMLElement>('.overflow-x-auto'));
  const prevOverflows = scrollContainers.map((el) => el.style.overflow);
  const prevWidth = element.style.width;
  const prevMaxWidth = element.style.maxWidth;

  try {
    for (const sc of scrollContainers) {
      sc.style.overflow = 'visible';
    }
    const maxChildScroll = scrollContainers.reduce(
      (max, sc) => Math.max(max, sc.scrollWidth + 40),
      0
    );
    const captureWidth = Math.max(element.scrollWidth, element.offsetWidth, maxChildScroll);
    if (captureWidth > element.offsetWidth) {
      element.style.width = `${captureWidth}px`;
      element.style.maxWidth = 'none';
    }

    const captureHeight = Math.max(element.scrollHeight, element.offsetHeight);
    const commonOpts = {
      cacheBust: true,
      pixelRatio: 2.5,
      backgroundColor: '#ffffff',
      width: captureWidth,
      height: captureHeight,
      filter: (node: HTMLElement) => {
        if (node instanceof HTMLElement && node.classList.contains('no-print')) {
          return false;
        }
        return true;
      },
    };

    let dataUrl: string;
    try {
      dataUrl = await toPng(element, commonOpts);
    } catch {
      dataUrl = await toPng(element, { ...commonOpts, skipFonts: true });
    }

    return {
      dataUrl,
      width: captureWidth,
      height: captureHeight,
    };
  } finally {
    element.style.width = prevWidth;
    element.style.maxWidth = prevMaxWidth;
    scrollContainers.forEach((sc, idx) => {
      sc.style.overflow = prevOverflows[idx];
    });
  }
}

export async function downloadElementAsPng(
  element: HTMLElement,
  filename: string
): Promise<void> {
  const { dataUrl } = await captureElementPng(element);
  const finalName = filename.toLowerCase().endsWith('.png') ? filename : `${filename}.png`;
  triggerDataUrlDownload(dataUrl, sanitizeFilename(finalName));
}

export async function downloadElementsAsPdf(
  elements: HTMLElement[],
  filename: string,
  orientation: 'portrait' | 'landscape' = 'portrait'
): Promise<void> {
  if (elements.length === 0) return;

  const pdf = new jsPDF({
    orientation,
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const margin = orientation === 'landscape' ? 6 : 8;
  const maxW = pageWidth - margin * 2;
  const maxH = pageHeight - margin * 2;

  for (let i = 0; i < elements.length; i++) {
    if (i > 0) {
      pdf.addPage('a4', orientation);
    }
    const { dataUrl, width, height } = await captureElementPng(elements[i]);
    const scale = Math.min(maxW / width, maxH / height);
    const renderW = width * scale;
    const renderH = height * scale;
    const offsetX = (pageWidth - renderW) / 2;
    const offsetY = (pageHeight - renderH) / 2;
    pdf.addImage(dataUrl, 'PNG', offsetX, offsetY, renderW, renderH, undefined, 'FAST');
  }

  const finalName = filename.toLowerCase().endsWith('.pdf') ? filename : `${filename}.pdf`;
  pdf.save(sanitizeFilename(finalName));
}
