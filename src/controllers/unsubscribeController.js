const contactService = require('../services/contactService');
const { verifyUnsubscribeToken } = require('../utils/unsubscribeToken');

const page = (title, message) => `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex">
  <title>${title}</title>
  <style>
    body { font-family: -apple-system, Segoe UI, Roboto, Arial, sans-serif; background:#f4f6f8; margin:0; display:flex; min-height:100vh; align-items:center; justify-content:center; }
    .card { background:#fff; padding:40px 48px; border-radius:10px; box-shadow:0 2px 12px rgba(0,0,0,.08); max-width:460px; text-align:center; }
    h1 { font-size:22px; margin:0 0 12px; color:#222; }
    p { color:#555; line-height:1.5; margin:0; }
  </style>
</head>
<body><div class="card"><h1>${title}</h1><p>${message}</p></div></body>
</html>`;

const unsubscribe = async (req, res) => {
  res.type('html');
  let ids;
  try {
    ids = verifyUnsubscribeToken(req.params.token);
  } catch (err) {
    return res.status(400).send(page('Invalid link', 'This unsubscribe link is invalid or has been tampered with.'));
  }
  const found = await contactService.unsubscribeContact(ids.userId, ids.contactId);
  if (!found) return res.status(404).send(page('Not found', 'We could not find this contact. It may have already been removed.'));
  return res.status(200).send(page('Unsubscribed', 'You have been unsubscribed from future emails.'));
};

module.exports = { unsubscribe };