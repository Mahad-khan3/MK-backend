const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { escapeHtml, fileSafeName } = require('./http');

const ascii = (value) => String(value ?? '').replace(/[^\x20-\x7E]/g, '');
const textValue = (value) => (value === null || value === undefined ? '' : String(value));

function buildExcelXml(sheets) {
  const worksheets = sheets.map((sheet) => {
    const rows = (sheet.rows || []).map((row) => {
      const cells = row.map((cell) => {
        const numeric = typeof cell === 'number' && Number.isFinite(cell);
        const type = numeric ? 'Number' : 'String';
        return `<Cell><Data ss:Type="${type}">${escapeHtml(textValue(cell))}</Data></Cell>`;
      }).join('');
      return `<Row>${cells}</Row>`;
    }).join('');
    return `<Worksheet ss:Name="${escapeHtml(sheet.name || 'Sheet')}"><Table>${rows}</Table></Worksheet>`;
  }).join('');
  return `<?xml version="1.0" encoding="UTF-8"?><?mso-application progid="Excel.Sheet"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">${worksheets}</Workbook>`;
}

function summaryItems(summary) {
  if (!summary) return [];
  return Object.entries(summary).filter(([, value]) => typeof value !== 'object').slice(0, 8).map(([key, value]) => [key.replace(/([A-Z])/g, ' $1').replace(/^./, (char) => char.toUpperCase()), textValue(value)]);
}

function renderAcademicPrint({ school, title, subtitle, columns, rows, summary }) {
  const items = summaryItems(summary);
  const headers = columns.map((column) => `<th>${escapeHtml(column.header)}</th>`).join('');
  const body = rows.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(textValue(column.get ? column.get(row) : row[column.key]))}</td>`).join('')}</tr>`).join('');
  const cards = items.map(([label, value]) => `<div class="card"><strong>${escapeHtml(value)}</strong>${escapeHtml(label)}</div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:0;padding:32px;color:#241f38;background:#fff}button{float:right;padding:8px 14px;border:0;border-radius:8px;background:#6d28d9;color:#fff;cursor:pointer}h1{margin:0 0 4px;font-size:22px}p.sub{margin:0 0 18px;color:#6b6480;font-size:12px}.cards{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px}.card{min-width:120px;border:1px solid #e5e0ef;border-radius:10px;padding:10px 12px;font-size:10px;color:#6b6480}.card strong{display:block;font-size:16px;color:#241f38}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #e5e0ef;padding:8px;text-align:left}th{background:#f5f1ff;color:#5b21b6}@media print{button{display:none}body{padding:12px}}
  </style></head><body><button onclick="window.print()">Print / Save PDF</button><h1>${escapeHtml(school?.schoolName || 'School')}</h1><p class="sub">${escapeHtml(title)} · ${escapeHtml(subtitle || '')}</p>${cards ? `<div class="cards">${cards}</div>` : ''}<table><thead><tr>${headers}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length}">No records found</td></tr>`}</tbody></table><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),350))</script></body></html>`;
}

function renderMarksheetPrint({ school, student, title, subtitle, columns, rows, summary }) {
  const info = [
    ['Student', student?.name],
    ['Student ID', student?.studentId],
    ['Roll No', student?.rollNumber],
    ['Class', student?.class],
    ['Section', student?.section],
  ].filter(([, value]) => value).map(([label, value]) => `<span><b>${escapeHtml(label)}:</b> ${escapeHtml(value)}</span>`).join('');
  const headers = columns.map((column) => `<th>${escapeHtml(column.header)}</th>`).join('');
  const body = rows.map((row) => `<tr>${columns.map((column) => `<td>${escapeHtml(textValue(column.get ? column.get(row) : row[column.key]))}</td>`).join('')}</tr>`).join('');
  const cards = summaryItems(summary).map(([label, value]) => `<div class="card"><strong>${escapeHtml(value)}</strong>${escapeHtml(label)}</div>`).join('');
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${escapeHtml(title)}</title><style>
    body{font-family:Arial,sans-serif;margin:0;padding:32px;color:#241f38;background:#fff}button{float:right;padding:8px 14px;border:0;border-radius:8px;background:#6d28d9;color:#fff;cursor:pointer}h1{margin:0 0 4px;font-size:22px}p.sub{margin:0 0 18px;color:#6b6480;font-size:12px}.info{display:flex;flex-wrap:wrap;gap:14px;border:1px solid #e5e0ef;border-radius:10px;padding:12px;margin-bottom:16px;font-size:12px}.cards{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:18px}.card{min-width:120px;border:1px solid #e5e0ef;border-radius:10px;padding:10px 12px;font-size:10px;color:#6b6480}.card strong{display:block;font-size:16px;color:#241f38}table{width:100%;border-collapse:collapse;font-size:11px}th,td{border:1px solid #e5e0ef;padding:8px;text-align:left}th{background:#f5f1ff;color:#5b21b6}@media print{button{display:none}body{padding:12px}}
  </style></head><body><button onclick="window.print()">Print / Save PDF</button><h1>${escapeHtml(school?.schoolName || 'School')}</h1><p class="sub">${escapeHtml(title)} · ${escapeHtml(subtitle || '')}</p><div class="info">${info}</div>${cards ? `<div class="cards">${cards}</div>` : ''}<table><thead><tr>${headers}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length}">No records found</td></tr>`}</tbody></table><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),350))</script></body></html>`;
}

function fitText(value, width, font, size) {
  let output = ascii(value);
  if (font.widthOfTextAtSize(output, size) <= width) return output;
  while (output.length > 1 && font.widthOfTextAtSize(`${output}...`, size) > width) output = output.slice(0, -1);
  return `${output}...`;
}

async function buildAcademicPdf({ school, title, subtitle, columns, rows, summary }) {
  const pdfDoc = await PDFDocument.create();
  const regular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const bold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);
  const width = 842;
  const height = 595;
  const margin = 28;
  const ink = rgb(0.14, 0.12, 0.22);
  const purple = rgb(0.43, 0.23, 0.75);
  const light = rgb(0.96, 0.94, 1);
  const border = rgb(0.86, 0.83, 0.92);
  let page = pdfDoc.addPage([width, height]);
  let y = height - 34;

  const header = () => {
    page.drawText(fitText(school?.schoolName || 'School', width - margin * 2, bold, 16), { x: margin, y, size: 16, font: bold, color: purple });
    y -= 20;
    page.drawText(fitText(title, width - margin * 2, bold, 12), { x: margin, y, size: 12, font: bold, color: ink });
    y -= 15;
    page.drawText(fitText(subtitle || '', width - margin * 2, regular, 9), { x: margin, y, size: 9, font: regular, color: ink });
    y -= 18;
    const summaryLine = summaryItems(summary).map(([label, value]) => `${label}: ${value}`).join('  |  ');
    if (summaryLine) {
      page.drawText(fitText(summaryLine, width - margin * 2, regular, 9), { x: margin, y, size: 9, font: regular, color: ink });
      y -= 16;
    }
  };

  const drawHeader = () => {
    const weight = columns.reduce((acc, column) => acc + (column.width || 1), 0);
    let x = margin;
    page.drawRectangle({ x: margin, y: y - 4, width: width - margin * 2, height: 20, color: light });
    columns.forEach((column) => {
      const cellWidth = (width - margin * 2) * (column.width || 1) / weight;
      page.drawText(fitText(column.header, cellWidth - 8, bold, 8), { x: x + 4, y, size: 8, font: bold, color: purple });
      x += cellWidth;
    });
    y -= 24;
  };

  header();
  drawHeader();

  rows.forEach((row) => {
    if (y < 52) {
      page = pdfDoc.addPage([width, height]);
      y = height - 34;
      drawHeader();
    }
    const weight = columns.reduce((acc, column) => acc + (column.width || 1), 0);
    let x = margin;
    columns.forEach((column) => {
      const cellWidth = (width - margin * 2) * (column.width || 1) / weight;
      const value = column.get ? column.get(row) : row[column.key];
      page.drawText(fitText(value, cellWidth - 8, regular, 8), { x: x + 4, y, size: 8, font: regular, color: ink });
      x += cellWidth;
    });
    page.drawLine({ start: { x: margin, y: y - 4 }, end: { x: width - margin, y: y - 4 }, thickness: 0.4, color: border });
    y -= 14;
  });

  return Buffer.from(await pdfDoc.save());
}

const academicFileName = (label, extension, ...parts) => `${fileSafeName([label, ...parts].join('-'))}.${extension}`;

module.exports = { buildExcelXml, renderAcademicPrint, renderMarksheetPrint, buildAcademicPdf, academicFileName };
