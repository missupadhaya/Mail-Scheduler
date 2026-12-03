const XLSX = require('xlsx');
const Contact = require('../models/Contact');
const AppError = require('../utils/AppError');
const { isValidDateString, pad } = require('../utils/dates');

const MAX_ROWS = 5000;
const BATCH_SIZE = 500;
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;.]+(\.[^\s@,;.]+)*\.[^\s@,;.]{2,}$/;

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const cellToString = (v) => (v === null || v === undefined ? '' : String(v).trim());

// Normalises a birthday cell (string, Excel serial number, or Date) to 'YYYY-MM-DD'.
// Returns { value } ('' when blank) or { error }.
const normalizeBirthday = (raw) => {
  if (raw === null || raw === undefined || raw === '') return { value: '' };
  let str;
  if (raw instanceof Date) {
    str = `${raw.getFullYear()}-${pad(raw.getMonth() + 1)}-${pad(raw.getDate())}`;
  } else if (typeof raw === 'number') {
    const p = XLSX.SSF.parse_date_code(raw);
    if (!p || raw < 1) return { error: 'invalid birthday (expected YYYY-MM-DD)' };
    str = `${pad(p.y, 4)}-${pad(p.m)}-${pad(p.d)}`;
  } else {
    str = String(raw).trim();
    if (str === '') return { value: '' };
  }
  return isValidDateString(str) ? { value: str } : { error: 'invalid birthday (expected YYYY-MM-DD)' };
};

const cleanHeader = (h) => {
  const s = cellToString(h).toLowerCase();
  return s.charCodeAt(0) === 0xfeff ? s.slice(1).trim() : s; // strip a stray BOM
};

// Pure function: buffer -> [{ row, name, email, birthday, group }]. Throws AppError(400) on file-level problems.
const parseBuffer = (buffer) => {
  let workbook;
  try {
    workbook = XLSX.read(buffer, { type: 'buffer', codepage: 65001, raw: true }) // raw: don't let CSV text be auto-converted to dates/numbers;
  } catch (err) {
    throw new AppError('Could not read the file. Make sure it is a valid .xlsx or .csv', 400);
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet || !sheet['!ref']) throw new AppError('The file is empty', 400);

  const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '', blankrows: true });
  const firstRowIdx = XLSX.utils.decode_range(sheet['!ref']).s.r; // sheet may not start at row 1

  const headers = (matrix[0] || []).map(cleanHeader);
  const col = {};
  ['name', 'email', 'birthday', 'group'].forEach((k) => {
    col[k] = headers.indexOf(k);
  });
  if (col.email === -1) throw new AppError('Missing required "email" column in header row', 400);

  const rows = [];
  for (let i = 1; i < matrix.length; i++) {
    const cells = matrix[i];
    if (cells.every((c) => cellToString(c) === '')) continue; // skip fully blank rows
    const get = (k) => (col[k] === -1 ? '' : cells[col[k]]);
    rows.push({
      row: firstRowIdx + i + 1, // Excel row number
      name: get('name'),
      email: get('email'),
      birthday: get('birthday'),
      group: get('group'),
    });
    if (rows.length > MAX_ROWS) throw new AppError(`Too many rows: maximum is ${MAX_ROWS} per upload`, 400);
  }
  return rows;
};

// Validates parsed rows individually. Returns { valid: [...], errors: [...] }.
const validateRows = (rows) => {
  const valid = [];
  const errors = [];
  for (const r of rows) {
    const rawEmail = cellToString(r.email);
    const email = rawEmail.toLowerCase();
    if (!email) {
      errors.push({ row: r.row, email: rawEmail, reason: 'email is required' });
      continue;
    }
    if (email.length > 254 || !EMAIL_RE.test(email)) {
      errors.push({ row: r.row, email: rawEmail, reason: 'invalid email format' });
      continue;
    }
    const b = normalizeBirthday(r.birthday);
    if (b.error) {
      errors.push({ row: r.row, email: rawEmail, reason: b.error });
      continue;
    }
    const contact = { email, name: cellToString(r.name) || 'there' };
    if (b.value) contact.birthday = b.value;
    const group = cellToString(r.group);
    if (group) contact.group = group;
    valid.push(contact);
  }
  return { valid, errors };
};

const findExistingEmails = async (userId, emails) => {
  const existing = new Set();
  for (let i = 0; i < emails.length; i += 1000) {
    const chunk = emails.slice(i, i + 1000);
    const docs = await Contact.find({ userId, email: { $in: chunk } }).select('email').lean();
    docs.forEach((d) => existing.add(d.email));
  }
  return existing;
};

const importContacts = async (userId, buffer) => {
  const rows = parseBuffer(buffer);
  const { valid, errors } = validateRows(rows);

  // Dedupe within the file (first occurrence wins), then against the user's saved contacts.
  let duplicates = 0;
  const seen = new Set();
  const unique = [];
  for (const c of valid) {
    if (seen.has(c.email)) duplicates++;
    else {
      seen.add(c.email);
      unique.push(c);
    }
  }
  const existing = await findExistingEmails(userId, unique.map((c) => c.email));
  const toInsert = unique.filter((c) => {
    if (existing.has(c.email)) {
      duplicates++;
      return false;
    }
    return true;
  });

  let inserted = 0;
  for (let i = 0; i < toInsert.length; i += BATCH_SIZE) {
    const batch = toInsert.slice(i, i + BATCH_SIZE).map((c) => ({ ...c, userId }));
    try {
      const docs = await Contact.insertMany(batch, { ordered: false });
      inserted += docs.length;
    } catch (err) {
      // Concurrent uploads can still collide on the unique index; count those as duplicates.
      const writeErrors = err.writeErrors || [];
      if (!writeErrors.length || !writeErrors.every((w) => (w.code ?? w.err?.code) === 11000)) throw err;
      inserted += batch.length - writeErrors.length;
      duplicates += writeErrors.length;
    }
  }

  return { total: rows.length, inserted, duplicates, invalid: errors.length, errors };
};

const listContacts = async (userId, { page, limit, search, group }) => {
  const filter = { userId };
  if (group) filter.group = group;
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    filter.$or = [{ name: rx }, { email: rx }];
  }
  const [items, total] = await Promise.all([
    Contact.find(filter)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    Contact.countDocuments(filter),
  ]);
  return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
};

const updateContact = async (userId, id, changes) => {
  const update = {};
  const unset = {};
  for (const [k, v] of Object.entries(changes)) {
    if ((k === 'birthday' || k === 'group') && (v === null || v === '')) unset[k] = 1;
    else update[k] = v;
  }
  const ops = {};
  if (Object.keys(update).length) ops.$set = update;
  if (Object.keys(unset).length) ops.$unset = unset;
  const contact = await Contact.findOneAndUpdate({ _id: id, userId }, ops, { returnDocument: 'after', runValidators: true }).lean();
  if (!contact) throw new AppError('Contact not found', 404);
  return contact;
};

const deleteContact = async (userId, id) => {
  const contact = await Contact.findOneAndDelete({ _id: id, userId }).lean();
  if (!contact) throw new AppError('Contact not found', 404);
};

// Marks a contact unsubscribed (idempotent). Returns false if the contact doesn't exist for that user.
const unsubscribeContact = async (userId, contactId) => {
  const r = await Contact.updateOne({ _id: contactId, userId }, { $set: { unsubscribed: true } });
  return r.matchedCount > 0;
};

module.exports = {
  unsubscribeContact,
  parseBuffer,
  validateRows,
  normalizeBirthday,
  importContacts,
  listContacts,
  updateContact,
  deleteContact,
  MAX_ROWS,
};