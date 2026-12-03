const rateLimit = require('express-rate-limit');
const { failure } = require('../utils/response');

const loginLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 5,
  standardHeaders: true,
  legacyHeaders: false,
  handler: (req, res) => failure(res, 'Too many login attempts. Please try again in a minute.', 429),
});

module.exports = { loginLimiter };