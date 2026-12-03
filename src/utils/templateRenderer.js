const { signUnsubscribeToken } = require('./unsubscribeToken');

const KNOWN = ['name', 'email', 'date', 'group'];
const HTML_RE = /<\/?[a-z][^>]*>/i;

const escapeHtml = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

// e.g. "December 2, 2026"
const formatDate = (date = new Date(), timeZone = 'Asia/Kolkata') =>
  new Intl.DateTimeFormat('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone }).format(date);

// Single-pass replace: inserted values are never re-scanned, so a name like "{{email}}" stays literal.
// Unknown placeholders become "".
const fill = (str, values, transform = (v) => v) =>
  String(str).replace(/\{\{([^{}]*)\}\}/g, (m, key) => {
    const k = key.trim().toLowerCase();
    return KNOWN.includes(k) ? transform(values[k] ?? '') : '';
  });

const htmlToText = (html) =>
  html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

const unsubscribeUrl = ({ contactId, userId }) => {
  const base = (process.env.BASE_URL || '').replace(/\/+$/, '');
  return `${base}/unsubscribe/${signUnsubscribeToken({ contactId, userId })}`;
};

/**
 * Renders a template for one recipient.
 * @param {{subject: string, body: string}} template
 * @param {{_id, name?, email?, group?}} contact   recipient (needs _id for the unsubscribe link)
 * @param {{userId, date?: Date, timezone?: string}} opts
 * @returns {{subject: string, html: string, text: string}}
 */
const renderTemplate = (template, contact, { userId, date, timezone } = {}) => {
  const values = {
    name: contact.name || 'there',
    email: contact.email || '',
    group: contact.group || '',
    date: formatDate(date, timezone),
  };
  const link = unsubscribeUrl({ contactId: contact._id, userId });

  // Subject is plain text: no HTML escaping, but strip newlines to prevent header injection.
  const subject = fill(template.subject, values).replace(/[\r\n]+/g, ' ').trim();

  const isHtml = HTML_RE.test(template.body);
  let htmlBody;
  let textBody;
  if (isHtml) {
    htmlBody = fill(template.body, values, escapeHtml);
    textBody = fill(htmlToText(template.body), values);
  } else {
    textBody = fill(template.body, values);
    htmlBody = escapeHtml(textBody).replace(/\r?\n/g, '<br>\n');
  }

  const html =
    `${htmlBody}\n<hr style="border:none;border-top:1px solid #ddd;margin:24px 0 12px">\n` +
    `<p style="font-size:12px;color:#888;">You are receiving this email because you are on a contact list. ` +
    `<a href="${escapeHtml(link)}">Unsubscribe</a> from future emails.</p>`;
  const text = `${textBody}\n\n--\nTo unsubscribe from future emails, visit: ${link}`;

  return { subject, html, text };
};

module.exports = { renderTemplate, escapeHtml, formatDate };