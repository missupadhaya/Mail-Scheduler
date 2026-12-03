const nodemailer = require('nodemailer');

let transporter = null;

// Built lazily from .env so importing this module never opens a connection (and tests can stub sendMail).
const getTransporter = () => {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT) || 587;
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465, // implicit TLS on 465, STARTTLS otherwise
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
      pool: true, // reuse connections for batches
      maxConnections: 5,
      maxMessages: 100,
    });
  }
  return transporter;
};

// message: { to, subject, html, text }. Sender defaults to SMTP_USER (override with optional MAIL_FROM).
const sendMail = (message) =>
  getTransporter().sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, ...message });

const closeTransporter = () => {
  if (transporter) transporter.close();
  transporter = null;
};

module.exports = { getTransporter, sendMail, closeTransporter };