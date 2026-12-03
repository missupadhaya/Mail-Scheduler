const jwt = require('jsonwebtoken');
const AppError = require('../utils/AppError');

const authenticate = (req, res, next) => {
  const header = req.headers.authorization || '';
  const [scheme, token] = header.split(' ');
  if (scheme !== 'Bearer' || !token) return next(new AppError('Missing or malformed Authorization header', 401));
  try {
    const payload = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    req.user = { id: payload.sub, role: payload.role };
    return next();
  } catch (err) {
    return next(new AppError('Invalid or expired access token', 401));
  }
};

// Usage: router.get('/x', authenticate, authorizeRole('admin'), handler)
const authorizeRole = (...roles) => (req, res, next) => {
  if (!req.user) return next(new AppError('Authentication required', 401));
  if (!roles.includes(req.user.role)) return next(new AppError('Forbidden: insufficient permissions', 403));
  return next();
};

// Query scope: admins see everything, users only their own records (documents with a userId field).
const scopeToUser = (req) => (req.user.role === 'admin' ? {} : { userId: req.user.id });

module.exports = { authenticate, authorizeRole, scopeToUser };