// Strict YYYY-MM-DD check that also verifies it is a real calendar date, 1900 <= date <= today.
const isValidDateString = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return false;
  return y >= 1900 && dt.getTime() <= Date.now();
};

const pad = (n, w = 2) => String(n).padStart(w, '0');

module.exports = { isValidDateString, pad };