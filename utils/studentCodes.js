const bwipjs = require('bwip-js');

const escapeHtml = (value) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#39;');

function buildStudentPayload(student) {
  return [
    student.studentId || 'STUDENT',
    student.name || '',
    student.class || '',
    student.section || '',
  ].join('|');
}

function colorize(svg, color) {
  return svg.replace(/<path\b([^>]*?)\s*\/?\s*>/g, (match, attrs) => {
    const cleaned = attrs
      .replace(/\s*fill="#[^"]*"/g, '')
      .replace(/\s*stroke="#[^"]*"/g, '')
      .replace(/\s*\/\s*$/, '');
    return `<path${cleaned} fill="${color}" stroke="${color}">`;
  });
}

function toDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

function generateStudentCodes(student) {
  const payload = buildStudentPayload(student);
  const qrSvg = colorize(bwipjs.toSVG({
    bcid: 'qrcode',
    text: payload,
    scale: 3,
    padding: 4,
  }), '#4C1D95');

  const barcodeText = (student.studentId || student.admissionNumber || 'STUDENT').replace(/[^A-Za-z0-9-]/g, '') || 'STUDENT';
  const barcodeSvg = colorize(bwipjs.toSVG({
    bcid: 'code128',
    text: barcodeText,
    scale: 2,
    height: 12,
    padding: 4,
  }), '#2E1A87');

  return {
    payload,
    barcodeText,
    qrSvg,
    barcodeSvg,
    qrDataUrl: toDataUrl(qrSvg),
    barcodeDataUrl: toDataUrl(barcodeSvg),
  };
}

module.exports = { buildStudentPayload, generateStudentCodes, toDataUrl, escapeHtml };
