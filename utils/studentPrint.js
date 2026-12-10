const fs = require('fs');
const path = require('path');
const { escapeHtml, fileSafeName } = require('./http');

function getLogoDataUri(logoPath) {
  if (!logoPath) return '';
  if (typeof logoPath === 'string' && logoPath.startsWith('data:image/')) {
    return /^data:image\/[a-zA-Z0-9.+-]+;base64,[a-zA-Z0-9+/=]+$/.test(logoPath) ? logoPath : '';
  }
  try {
    const uploadDir = process.env.VERCEL ? '/tmp' : path.join(__dirname, '..', 'uploads');
    const filename = String(logoPath).replace('/uploads/', '');
    const filePath = path.join(uploadDir, filename);
    if (!fs.existsSync(filePath)) return '';
    const ext = path.extname(filename).toLowerCase().replace('.', '');
    const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml' };
    return `data:${mimeMap[ext] || 'image/png'};base64,${fs.readFileSync(filePath).toString('base64')}`;
  } catch (e) {
    return '';
  }
}

const line = (label, value, filled) => `
  <div class="field">
    <span class="label">${escapeHtml(label)}</span>
    <span class="value ${filled ? '' : 'blank'}">${filled && value !== '' && value != null ? escapeHtml(value) : '&nbsp;'}</span>
  </div>`;

function renderAdmissionForm({ student, school, filled, codes }) {
  const logo = getLogoDataUri(school?.logo);
  const s = student || {};
  const value = (key, fallback = '') => (filled ? (s[key] ?? fallback) : '');
  const dob = s.dateOfBirth ? new Date(s.dateOfBirth).toLocaleDateString('en-GB') : '';
  const admissionDate = s.admissionDate ? new Date(s.admissionDate).toLocaleDateString('en-GB') : '';
  const subjects = Array.isArray(s.academicInfo?.subjects) ? s.academicInfo.subjects.join(', ') : '';
  const generated = new Date().toLocaleString('en-GB');

  const photoBlock = filled && s.photo
    ? `<img src="${escapeHtml(s.photo)}" alt="Student photo" class="photo" />`
    : '<div class="photo placeholder">Photo</div>';

  const codeBlock = filled && codes ? `
    <div class="codes">
      <div class="code-box">
        <div class="code-art">${codes.qrSvg}</div>
        <span>QR · ${escapeHtml(codes.payload)}</span>
      </div>
      <div class="code-box">
        <div class="code-art barcode">${codes.barcodeSvg}</div>
        <span>Barcode · ${escapeHtml(codes.barcodeText)}</span>
      </div>
    </div>` : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${filled ? 'Admission Form - ' + escapeHtml(s.name || 'Student') : 'Blank Admission Form'}</title>
  <style>
    @page { size: A4; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: Arial, 'Segoe UI', sans-serif; color: #1E1B4B; margin: 0; background: #F5F3FF; }
    .toolbar { max-width: 960px; margin: 16px auto 0; display: flex; justify-content: flex-end; gap: 10px; }
    .toolbar button { background: linear-gradient(135deg, #2E1A87, #6D28D9); color: #fff; border: 0; border-radius: 999px; padding: 10px 22px; font-size: 14px; font-weight: 600; cursor: pointer; box-shadow: 0 6px 16px rgba(76,29,149,.25); }
    .sheet { max-width: 960px; margin: 16px auto 40px; background: #fff; border: 2px solid #6D28D9; border-radius: 18px; padding: 34px 40px; box-shadow: 0 12px 32px rgba(76,29,149,.12); }
    .head { display: flex; align-items: center; gap: 18px; border-bottom: 2px dashed #DDD6FE; padding-bottom: 18px; margin-bottom: 22px; }
    .head img { height: 66px; max-width: 120px; object-fit: contain; }
    .head h1 { margin: 0; color: #4C1D95; font-size: 27px; letter-spacing: -.02em; }
    .head p { margin: 5px 0 0; color: #6B7280; font-size: 12px; }
    .form-title { text-align: center; margin: 0 0 22px; }
    .form-title h2 { margin: 0; font-size: 20px; color: #2E1A87; letter-spacing: .04em; text-transform: uppercase; }
    .form-title span { display: inline-block; margin-top: 6px; background: #EDE9FE; color: #5B21B6; border-radius: 999px; padding: 3px 14px; font-size: 11px; font-weight: bold; }
    .profile-row { display: flex; gap: 22px; align-items: center; margin-bottom: 20px; }
    .photo { width: 92px; height: 108px; border: 2px solid #DDD6FE; border-radius: 12px; object-fit: cover; background: #F5F3FF; }
    .photo.placeholder { display: flex; align-items: center; justify-content: center; color: #A78BFA; font-size: 12px; }
    .grid { flex: 1; display: grid; grid-template-columns: repeat(3, 1fr); gap: 14px 18px; }
    .field { display: flex; flex-direction: column; gap: 4px; }
    .field .label { font-size: 10px; text-transform: uppercase; letter-spacing: .06em; color: #6B7280; font-weight: 700; }
    .field .value { font-size: 13px; font-weight: 700; min-height: 20px; border-bottom: 1px solid #E5E7EB; padding-bottom: 3px; }
    .field .value.blank { border-bottom: 1px solid #9CA3AF; }
    h3.section { margin: 24px 0 12px; font-size: 13px; text-transform: uppercase; letter-spacing: .06em; color: #5B21B6; border-left: 4px solid #7C3AED; padding-left: 10px; }
    .declaration { background: #F8F6FF; border: 1px solid #EDE9FE; border-radius: 12px; padding: 14px 18px; font-size: 12px; line-height: 1.7; color: #4B5563; }
    .signs { display: flex; justify-content: space-between; margin-top: 34px; font-size: 12px; font-weight: 600; color: #4B5563; }
    .signs div { width: 30%; text-align: center; border-top: 1px solid #9CA3AF; padding-top: 8px; }
    .codes { display: flex; gap: 20px; margin-top: 18px; justify-content: center; }
    .code-box { text-align: center; font-size: 10px; color: #6B7280; }
    .code-art { width: 110px; height: 110px; display: flex; align-items: center; justify-content: center; }
    .code-art svg { width: 100%; height: 100%; }
    .code-art.barcode { width: 190px; height: 110px; }
    .footer { text-align: center; margin-top: 22px; font-size: 10px; color: #9CA3AF; }
    @media print {
      body { background: #fff; }
      .toolbar { display: none; }
      .sheet { border: 0; box-shadow: none; margin: 0; max-width: none; padding: 0; }
      * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    }
  </style>
</head>
<body>
  <div class="toolbar"><button type="button" onclick="window.print()">Print Admission Form</button></div>
  <div class="sheet">
    <div class="head">
      ${logo ? `<img src="${escapeHtml(logo)}" alt="School logo" />` : ''}
      <div>
        <h1>${escapeHtml(school?.schoolName || 'School Name')}</h1>
        <p>${escapeHtml(school?.address || 'School address')}${school?.phone ? ' &nbsp;|&nbsp; ' + escapeHtml(school.phone) : ''}</p>
        <p>Admission &amp; Student Records Office</p>
      </div>
    </div>

    <div class="form-title">
      <h2>Student Admission Form</h2>
      <span>${filled ? 'Filled Copy' : 'Blank Copy'} &nbsp;·&nbsp; Session ${escapeHtml(s.academicInfo?.academicYear || new Date().getFullYear())}</span>
    </div>

    <div class="profile-row">
      ${photoBlock}
      <div class="grid">
        ${line('Student Name', value('name'), filled)}
        ${line('Father Name', value('fatherName'), filled)}
        ${line('Date of Birth', dob, filled)}
        ${line('Gender', value('gender'), filled)}
        ${line('Contact Number', value('studentPhone', '—'), filled)}
        ${line('Parent Contact', value('parentPhone'), filled)}
        ${line('Admission Date', admissionDate, filled)}
        ${line('Admission Number', value('admissionNumber'), filled)}
        ${line('Student ID', value('studentId'), filled)}
        ${line('Class', value('class'), filled)}
        ${line('Section', value('section'), filled)}
        ${line('Roll Number', value('rollNumber'), filled)}
        ${line('Previous School', value('previousSchool', '—'), filled)}
        ${line('Previous Class', filled ? (s.academicInfo?.previousClass || '—') : '', filled)}
        ${line('Monthly Fee (PKR)', filled ? (s.monthlyFee ?? 0).toLocaleString() : '', filled)}
        ${line('Address', value('address'), filled)}
        ${line('Subjects', subjects, filled)}
      </div>
    </div>

    <h3 class="section">Declaration</h3>
    <div class="declaration">
      I hereby declare that the information provided above is true and correct to the best of my knowledge. I agree to abide by the rules and regulations of the school and understand that the fee once deposited is non-refundable. The school reserves the right to verify the information and take necessary action if any detail is found to be incorrect.
    </div>

    ${codeBlock}

    <div class="signs">
      <div>Parent / Guardian Signature</div>
      <div>Class Teacher Signature</div>
      <div>Principal / Admin Signature</div>
    </div>

    <div class="footer">
      ${filled ? `Generated from SchoolERP on ${escapeHtml(generated)} · ${escapeHtml(s.studentId || '')}` : 'Blank admission form · Fill all fields before submission'}
    </div>
  </div>
</body>
</html>`;
}

function formFileName(student, filled) {
  return `${filled ? 'admission-form' : 'blank-admission-form'}-${fileSafeName(student?.name || 'student')}.html`;
}

module.exports = { renderAdmissionForm, getLogoDataUri, formFileName };
