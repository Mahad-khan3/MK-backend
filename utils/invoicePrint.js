const fs = require('fs');
const path = require('path');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { MONTHS, escapeHtml, fileSafeName } = require('./http');

const money = (value) => `PKR ${Number(value || 0).toLocaleString()}`;
const dateLabel = (value) => {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleDateString('en-GB');
};

function logoDataUri(logo) {
  if (!logo) return '';
  if (typeof logo === 'string' && logo.startsWith('data:image/')) {
    return /^data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+$/.test(logo) ? logo : '';
  }
  try {
    const uploadDir = process.env.VERCEL ? '/tmp' : path.join(__dirname, '..', 'uploads');
    const filename = String(logo).replace('/uploads/', '');
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) return '';
    const ext = path.extname(filename).toLowerCase().replace('.', '');
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
    return `data:${mimeMap[ext] || 'image/png'};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch (error) {
    return '';
  }
}

function statusClass(status) {
  if (status === 'Paid') return 'paid';
  if (status === 'Partially Paid') return 'partial';
  if (status === 'Overdue') return 'overdue';
  return 'pending';
}

function paymentRows(payments) {
  if (!payments.length) return '<tr><td colspan="5" class="empty">No payments recorded for this invoice</td></tr>';
  return payments.map((payment) => `
    <tr>
      <td>${escapeHtml(dateLabel(payment.paymentDate))}</td>
      <td>${escapeHtml(money(payment.amount))}</td>
      <td>${escapeHtml(payment.paymentMethod || '—')}</td>
      <td>${escapeHtml(payment.receiptNumber || '—')}</td>
      <td>${escapeHtml(payment.transactionId || payment.referenceNumber || '—')}</td>
    </tr>
  `).join('');
}

function renderInvoiceHtml({ school, student, invoice, payments = [], autoPrint = false }) {
  const logo = logoDataUri(school?.logo);
  const studentName = student?.name || 'Student';
  const className = `${student?.class || '—'} ${student?.section || ''}`.trim();
  const lines = [
    ['Monthly fee', money(invoice.monthlyFee)],
    ['Discount / concession', `- ${money(invoice.discountAmount)}`],
    ['Payable for this month', money(invoice.payableAmount)],
    ['Previous outstanding dues', money(invoice.previousDueAmount)],
    ['Total paid', money(invoice.paidAmount)],
    ['Balance', money(invoice.balanceAmount ?? invoice.remainingAmount)],
  ].map(([label, value]) => `<tr><td class="left">${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`).join('');

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><title>Invoice ${escapeHtml(invoice.invoiceNumber || invoice._id)}</title>
<style>
  body { font-family: Arial, sans-serif; margin: 28px; color: #1e1b4b; }
  .sheet { max-width: 840px; margin: auto; border: 2px solid #5e17eb; border-radius: 18px; padding: 30px; }
  .top { text-align: center; border-bottom: 2px dashed #ddd; padding-bottom: 16px; }
  .top img { max-height: 64px; }
  .top h1 { color: #5e17eb; margin: 8px 0 4px; font-size: 24px; }
  .top p { margin: 3px 0; color: #666; font-size: 12px; }
  .meta { display: flex; justify-content: space-between; gap: 16px; margin: 20px 0 10px; font-size: 12px; }
  .meta strong { display: block; color: #111; font-size: 13px; }
  .badge { display: inline-block; border-radius: 20px; padding: 5px 16px; font-weight: bold; font-size: 12px; }
  .paid { background: #dcfce7; color: #166534; }
  .partial { background: #fef3c7; color: #92400e; }
  .pending { background: #fee2e2; color: #991b1b; }
  .overdue { background: #fecaca; color: #7f1d1d; }
  h3 { margin-top: 22px; font-size: 15px; }
  table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 12px; }
  th { background: #5e17eb; color: white; padding: 9px; }
  td { padding: 9px; border-bottom: 1px solid #eee; text-align: center; }
  td.left, th.left { text-align: left; }
  .total td { border-top: 2px solid #5e17eb; border-bottom: 2px solid #5e17eb; font-weight: bold; color: #5e17eb; }
  .empty { color: #888; padding: 18px; }
  .foot { margin-top: 24px; text-align: center; font-size: 11px; color: #777; }
  @media print { body { margin: 0; } .sheet { border: 0; } }
</style></head><body><div class="sheet">
  <div class="top">
    ${logo ? `<img src="${escapeHtml(logo)}" alt="School logo" />` : ''}
    <h1>${escapeHtml(school?.schoolName || 'School')}</h1>
    <p>${escapeHtml(school?.address || '')} ${school?.phone ? `| ${escapeHtml(school.phone)}` : ''}</p>
    <p>Monthly Fee Invoice</p>
  </div>
  <div class="meta">
    <div>Invoice No<strong>${escapeHtml(invoice.invoiceNumber || '—')}</strong></div>
    <div>Issue Date<strong>${escapeHtml(dateLabel(invoice.issueDate))}</strong></div>
    <div>Due Date<strong>${escapeHtml(dateLabel(invoice.dueDate))}</strong></div>
    <div>Status<strong><span class="badge ${statusClass(invoice.paymentStatus)}">${escapeHtml(invoice.paymentStatus)}</span></strong></div>
  </div>
  <div class="meta">
    <div>Student<strong>${escapeHtml(studentName)}</strong></div>
    <div>Father<strong>${escapeHtml(student?.fatherName || '—')}</strong></div>
    <div>Class / Section<strong>${escapeHtml(className)}</strong></div>
    <div>Student ID<strong>${escapeHtml(student?.studentId || '—')}</strong></div>
  </div>
  <div class="meta">
    <div>Period<strong>${escapeHtml(invoice.month)} ${invoice.year}</strong></div>
    <div>Voucher<strong>${escapeHtml(invoice.voucherNumber || '—')}</strong></div>
    <div>Payment Date<strong>${escapeHtml(dateLabel(invoice.paymentDate))}</strong></div>
    <div>Receipt<strong>${escapeHtml(invoice.receiptNumber || '—')}</strong></div>
  </div>
  <h3>Fee Summary</h3>
  <table><tbody>${lines}<tr class="total"><td class="left">Net Balance</td><td>${escapeHtml(money(invoice.balanceAmount ?? invoice.remainingAmount))}</td></tr></tbody></table>
  <h3>Payment History</h3>
  <table><thead><tr><th>Date</th><th>Amount</th><th>Method</th><th>Receipt</th><th>Reference</th></tr></thead><tbody>${paymentRows(payments)}</tbody></table>
  <p class="foot">Computer-generated monthly fee invoice · ${escapeHtml(`${invoice.month} ${invoice.year}`)}</p>
</div>${autoPrint ? '<script>window.print();</script>' : ''}</body></html>`;
}

const ascii = (value) => String(value ?? '').replace(/[^\x20-\x7E]/g, '?');

async function renderInvoicePdf({ school, student, invoice, payments = [] }) {
  const doc = await PDFDocument.create();
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]);
  let y = 800;
  const line = (value, size = 11, strong = false) => {
    if (y < 60) {
      page = doc.addPage([595, 842]);
      y = 800;
    }
    page.drawText(ascii(value), { x: 50, y, size, font: strong ? bold : regular, color: rgb(0.12, 0.09, 0.29) });
    y -= size + 9;
  };

  line(school?.schoolName || 'School', 18, true);
  line(school?.address || '');
  line(`${invoice.month} ${invoice.year} Monthly Fee Invoice`, 13, true);
  line(`Invoice: ${invoice.invoiceNumber || '—'}   Status: ${invoice.paymentStatus || '—'}`);
  line(`Student: ${student?.name || '—'}   Class: ${student?.class || '—'} ${student?.section || ''}`);
  line(`Father: ${student?.fatherName || '—'}   Student ID: ${student?.studentId || '—'}`);
  line(`Issue Date: ${dateLabel(invoice.issueDate)}   Due Date: ${dateLabel(invoice.dueDate)}`);
  y -= 8;
  line('Fee Summary', 13, true);
  line(`Monthly fee: ${money(invoice.monthlyFee)}`);
  line(`Discount / concession: ${money(invoice.discountAmount)}`);
  line(`Payable this month: ${money(invoice.payableAmount)}`);
  line(`Previous outstanding dues: ${money(invoice.previousDueAmount)}`);
  line(`Total paid: ${money(invoice.paidAmount)}`);
  line(`Balance: ${money(invoice.balanceAmount ?? invoice.remainingAmount)}`, 12, true);
  y -= 8;
  line('Payment History', 13, true);
  payments.forEach((payment) => {
    line(`${dateLabel(payment.paymentDate)}  ${money(payment.amount)}  ${payment.paymentMethod || '-'}  ${payment.receiptNumber || '-'}`);
  });
  if (!payments.length) line('No payments recorded for this invoice');
  return Buffer.from(await doc.save());
}

const invoiceFileName = (invoice, extension = 'html') => {
  const prefix = invoice.invoiceNumber || `${invoice.month}-${invoice.year}`;
  return `${fileSafeName(`invoice-${prefix}`)}.${extension}`;
};

module.exports = { MONTHS, renderInvoiceHtml, renderInvoicePdf, invoiceFileName };
