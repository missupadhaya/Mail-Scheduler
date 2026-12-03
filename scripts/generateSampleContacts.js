// Generates samples/sample_contacts.xlsx (320 rows: 280 valid, 25 duplicates, 15 invalid). Deterministic.
// Usage: npm run generate:sample
const path = require('path');
const XLSX = require('xlsx');

let seed = 42;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) % 4294967296;
  return seed / 4294967296;
};
const pick = (arr) => arr[Math.floor(rand() * arr.length)];

const FIRST = ['Aarav', 'Priya', 'Rahul', 'Sneha', 'Vikram', 'Ananya', 'Rohan', 'Kavya', 'Arjun', 'Meera', 'Ishaan', 'Diya', 'Karan', 'Neha', 'Siddharth', 'Pooja'];
const LAST = ['Sharma', 'Patel', 'Iyer', 'Gupta', 'Reddy', 'Nair', 'Singh', 'Mehta', 'Kapoor', 'Das', 'Joshi', 'Rao'];
const GROUPS = ['Sales', 'Marketing', 'Engineering'];
const serial = (y, m, d) => (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86400000;
const pad = (n) => String(n).padStart(2, '0');

const rows = []; // each: { name, email, birthday (string | {serial}), group }

// 280 valid, unique rows
for (let i = 0; i < 280; i++) {
  const first = pick(FIRST);
  const last = pick(LAST);
  const y = 1970 + Math.floor(rand() * 35);
  const m = 1 + Math.floor(rand() * 12);
  const d = 1 + Math.floor(rand() * 28);
  rows.push({
    name: i % 25 === 0 ? '' : `${first} ${last}`, // a few blank names -> "there"
    email: `${first}.${last}${i}@example.com`.toLowerCase(),
    birthday: i % 9 === 0 ? { serial: serial(y, m, d) } : i % 17 === 0 ? '' : `${y}-${pad(m)}-${pad(d)}`,
    group: GROUPS[i % 3],
  });
}

// 25 duplicates of earlier valid rows (some with different casing / whitespace)
for (let i = 0; i < 25; i++) {
  const src = rows[i * 7];
  rows.push({
    name: src.name,
    email: i % 2 ? ` ${src.email.toUpperCase()} ` : src.email,
    birthday: src.birthday,
    group: src.group,
  });
}

// 15 invalid rows (bad emails / bad dates)
const invalid = [
  { name: 'No At Sign', email: 'invalid.example.com', birthday: '1990-01-01', group: 'Sales' },
  { name: 'No Domain', email: 'user@', birthday: '1991-02-02', group: 'Marketing' },
  { name: 'No TLD', email: 'user@localhost', birthday: '1992-03-03', group: 'Engineering' },
  { name: 'Has Space', email: 'john doe@example.com', birthday: '1993-04-04', group: 'Sales' },
  { name: 'Empty Email', email: '', birthday: '1994-05-05', group: 'Marketing' },
  { name: 'Double At', email: 'a@@example.com', birthday: '1995-06-06', group: 'Engineering' },
  { name: 'Bad Month', email: 'badmonth@example.com', birthday: '1990-13-01', group: 'Sales' },
  { name: 'Bad Day', email: 'badday@example.com', birthday: '1990-02-30', group: 'Marketing' },
  { name: 'Wrong Format', email: 'wrongfmt@example.com', birthday: '12/05/1990', group: 'Engineering' },
  { name: 'Text Date', email: 'textdate@example.com', birthday: 'not a date', group: 'Sales' },
  { name: 'Future Date', email: 'future@example.com', birthday: '2999-01-01', group: 'Marketing' },
  { name: 'Short Date', email: 'shortdate@example.com', birthday: '1990-1-1', group: 'Engineering' },
  { name: 'Comma Email', email: 'a,b@example.com', birthday: '1990-01-01', group: 'Sales' },
  { name: 'Missing Local', email: '@example.com', birthday: '1990-01-01', group: 'Marketing' },
  { name: 'Dot Only', email: 'x@.com', birthday: '1990-01-01', group: 'Engineering' },
];
rows.push(...invalid);

// Shuffle deterministically.
const ordered = rows.slice();
for (let i = ordered.length - 1; i > 0; i--) {
  const j = Math.floor(rand() * (i + 1));
  [ordered[i], ordered[j]] = [ordered[j], ordered[i]];
}

const header = ['Name', 'Email', 'Birthday', 'Group'];
const ws = XLSX.utils.aoa_to_sheet([header, ...ordered.map((r) => [r.name, r.email, '', r.group])]);
ordered.forEach((r, i) => {
  const addr = XLSX.utils.encode_cell({ r: i + 1, c: 2 });
  if (r.birthday && typeof r.birthday === 'object') ws[addr] = { t: 'n', v: r.birthday.serial, z: 'yyyy-mm-dd' };
  else if (r.birthday) ws[addr] = { t: 's', v: r.birthday };
});
ws['!cols'] = [{ wch: 22 }, { wch: 34 }, { wch: 12 }, { wch: 14 }];

const wb = XLSX.utils.book_new();
XLSX.utils.book_append_sheet(wb, ws, 'Contacts');
const out = path.join(__dirname, '..', 'samples', 'sample_contacts.xlsx');
XLSX.writeFile(wb, out);
console.log(`Wrote ${ordered.length} rows to ${out}`);