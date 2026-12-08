/**
 * ระบบรับสมัครนักศึกษาฝึกงาน (บูธ + QR code)
 * - doGet: เสิร์ฟหน้าฟอร์ม Index.html (ลิงก์ Web app นี้คือลิงก์ที่ใช้ทำ QR)
 * - submitApplication: บันทึกข้อมูลลงชีต "Applications" และเก็บไฟล์ลง Google Drive
 * - doPost: รองรับกรณีเอา Index.html ไปโฮสต์ที่อื่นแล้ว POST เข้ามา
 *
 * วิธีติดตั้งดูใน README.md
 */

const CONFIG = {
  SHEET_NAME: 'Applications',
  ROOT_FOLDER_NAME: 'Internship Applications',
  MAX_FILE_BYTES: 5 * 1024 * 1024, // 5 MB ต่อไฟล์
  ALLOWED_MIME: ['application/pdf', 'image/jpeg', 'image/png'],
  IMAGE_MIME: ['image/jpeg', 'image/png'],
  PAGE_TITLE: 'สมัครฝึกงาน Compattana',
};

const HEADERS = [
  'Application ID', 'Submitted at', 'ชื่อ-นามสกุล', 'ชื่อเล่น', 'อีเมล', 'เบอร์โทร',
  'มหาวิทยาลัย', 'คณะ / สาขา', 'ชั้นปี', 'GPAX', 'ตำแหน่งที่สนใจ',
  'เริ่มฝึก', 'สิ้นสุดฝึก', 'Portfolio / ผลงาน',
  'Q1 นิยามตัวเอง 3 คำ', 'Q2 รับมือกับงานใหม่', 'Q2 เล่าเพิ่ม',
  'Q3 อยากได้อะไรจากการฝึกงาน', 'Q3 เล่าเพิ่ม',
  'Q4 เครื่องมือที่ใช้ได้', 'Q5 ผลงานที่ภูมิใจ',
  'รูป', 'Resume', 'Folder', 'สถานะ', 'โน้ตจากทีม',
];

const REQUIRED = ['fullName', 'nickname', 'email', 'phone', 'university', 'faculty',
  'year', 'gpax', 'position', 'q1', 'q2', 'q3', 'q5'];

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle(CONFIG.PAGE_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1')
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

function doPost(e) {
  let result;
  try {
    result = submitApplication(JSON.parse(e.postData.contents));
  } catch (err) {
    result = { ok: false, error: String(err.message || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(result))
    .setMimeType(ContentService.MimeType.JSON);
}

/** เรียกจากหน้าเว็บผ่าน google.script.run */
function submitApplication(data) {
  validate_(data);

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    const id = makeId_();

    // สร้างโฟลเดอร์เฉพาะคนที่แนบไฟล์มา
    let folder = null, photo = null, resume = null;
    if (data.photo || data.resume) {
      folder = getRootFolder_().createFolder(id + ' - ' + clean_(data.fullName));
      if (data.photo) photo = saveFile_(folder, data.photo, 'Photo');
      if (data.resume) resume = saveFile_(folder, data.resume, 'Resume');
    }

    const tz = Session.getScriptTimeZone();
    const row = [
      id,
      Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd HH:mm:ss'),
      data.fullName, data.nickname, data.email, data.phone,
      data.university, data.faculty, data.year, data.gpax, data.position,
      data.startDate || 'ยังไม่แน่ใจ', data.endDate || 'ยังไม่แน่ใจ', data.portfolio || '',
      data.q1, data.q2, data.q2Note || '', data.q3, data.q3Note || '',
      (data.q4 || []).join(', '), data.q5,
    ].map(safeCell_);

    row.push(
      photo ? link_(photo.getUrl(), 'ดูรูป') : '',
      resume ? link_(resume.getUrl(), 'Resume') : '',
      folder ? link_(folder.getUrl(), 'เปิดโฟลเดอร์') : '',
      'ใหม่',
      ''
    );

    getSheet_().appendRow(row);
    return { ok: true, id: id };
  } finally {
    lock.releaseLock();
  }
}

/* ---------- helpers ---------- */

function validate_(d) {
  if (!d || typeof d !== 'object') throw new Error('ข้อมูลไม่ถูกต้อง');
  REQUIRED.forEach(function (k) {
    if (!d[k] || !String(d[k]).trim()) throw new Error('กรุณากรอกข้อมูลให้ครบ (' + k + ')');
  });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw new Error('อีเมลไม่ถูกต้อง');
  const g = Number(d.gpax);
  if (!(g >= 0 && g <= 4)) throw new Error('GPAX ต้องอยู่ระหว่าง 0.00 - 4.00');
  if (!d.consent) throw new Error('กรุณายินยอมให้เก็บข้อมูลก่อนส่ง');
  // รูปและ Resume ไม่บังคับ แต่ถ้าส่งมาต้องเป็นชนิดไฟล์ที่รับ
  if (d.photo && CONFIG.IMAGE_MIME.indexOf(d.photo.type) < 0) throw new Error('รูปต้องเป็น JPG หรือ PNG');
  if (d.resume && CONFIG.ALLOWED_MIME.indexOf(d.resume.type) < 0) throw new Error('Resume ต้องเป็น PDF, JPG หรือ PNG');
  ['photo', 'resume'].forEach(function (k) {
    if (d[k] && !d[k].base64) throw new Error('ไฟล์ ' + k + ' เสียหาย ลองแนบใหม่');
  });
}

function saveFile_(folder, f, label) {
  const bytes = Utilities.base64Decode(f.base64);
  if (bytes.length > CONFIG.MAX_FILE_BYTES) throw new Error('ไฟล์ ' + label + ' ใหญ่เกิน 5 MB');
  const ext = (String(f.name).match(/\.[a-z0-9]{1,5}$/i) || [''])[0];
  const blob = Utilities.newBlob(bytes, f.type, label + ext);
  return folder.createFile(blob);
}

function getRootFolder_() {
  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('ROOT_FOLDER_ID');
  if (id) {
    try { return DriveApp.getFolderById(id); } catch (e) { /* ถูกลบไปแล้ว สร้างใหม่ */ }
  }
  const folder = DriveApp.createFolder(CONFIG.ROOT_FOLDER_NAME);
  props.setProperty('ROOT_FOLDER_ID', folder.getId());
  return folder;
}

function getSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sh) sh = ss.insertSheet(CONFIG.SHEET_NAME);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
    const statusCol = HEADERS.indexOf('สถานะ') + 1;
    const rule = SpreadsheetApp.newDataValidation()
      .requireValueInList(['ใหม่', 'น่าสนใจ', 'นัดสัมภาษณ์', 'รับ', 'ไม่ผ่าน'], true).build();
    sh.getRange(2, statusCol, 1000, 1).setDataValidation(rule);
  }
  return sh;
}

function makeId_() {
  const d = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyMMdd');
  const r = Math.floor(Math.random() * 1e4).toString().padStart(4, '0');
  return 'IN' + d + '-' + r;
}

/** กันสูตร (=, +, -, @) ที่พิมพ์มาจากฟอร์มไม่ให้ทำงานในชีต */
function safeCell_(v) {
  const s = String(v == null ? '' : v).trim().slice(0, 5000);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function link_(url, label) {
  return '=HYPERLINK("' + url + '","' + label + '")';
}

function clean_(s) {
  return String(s).replace(/[\\/:*?"<>|]/g, '').trim().slice(0, 60);
}

/** รันครั้งแรกจากเอดิเตอร์ เพื่อกดอนุญาตสิทธิ์ Drive/Sheets และสร้างชีต+โฟลเดอร์ */
function setup() {
  getSheet_();
  const f = getRootFolder_();
  Logger.log('พร้อมใช้งาน: โฟลเดอร์ไฟล์ = ' + f.getUrl());
}
