const jwt = require('jsonwebtoken');

// Separate secret so an unsubscribe token can never be accepted as an access token (and vice versa).
const secret = () => process.env.JWT_UNSUBSCRIBE_SECRET || `${process.env.JWT_ACCESS_SECRET}:unsubscribe`;

// No expiry on purpose: unsubscribe links must keep working for old emails.
const signUnsubscribeToken = ({ contactId, userId }) =>
  jwt.sign({ contactId: String(contactId), userId: String(userId), purpose: 'unsubscribe' }, secret());

// Returns { contactId, userId } or throws if invalid.
const verifyUnsubscribeToken = (token) => {
  const p = jwt.verify(token, secret());
  if (p.purpose !== 'unsubscribe' || !p.contactId || !p.userId) throw new Error('Wrong token purpose');
  return { contactId: p.contactId, userId: p.userId };
};

module.exports = { signUnsubscribeToken, verifyUnsubscribeToken };