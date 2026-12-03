const logger = require('../config/logger');
const { failure } = require('../utils/response');

const notFoundHandler = (req, res) => failure(res, `Route not found: ${req.method} ${req.originalUrl}`, 404);

// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  let statusCode = err.statusCode || err.status || 500;
  let message = err.message || 'Internal Server Error';
  let data = err.data || null;

  if (err.isJoi) {
    statusCode = 400;
    message = 'Validation failed';
    data = err.details.map((d) => d.message);
  } else if (err.name === 'ValidationError' && err.errors) {
    statusCode = 400;
    message = 'Validation failed';
    data = Object.values(err.errors).map((e) => e.message);
  } else if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ${err.path}: ${err.value}`;
  } else if (err.code === 11000) {
    statusCode = 409;
    message = 'Duplicate value: resource already exists';
    data = err.keyValue || null;
  } else if (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Invalid or expired token';
  } else if (err.name === 'MulterError') {
    statusCode = 400;
  } else if (err.type === 'entity.parse.failed') {
    statusCode = 400;
    message = 'Malformed JSON body';
  }

  if (statusCode >= 500) {
    logger.error(`${req.method} ${req.originalUrl} - ${err.message}`, { stack: err.stack });
    if (process.env.NODE_ENV === 'production') message = 'Internal Server Error';
  } else {
    logger.warn(`${req.method} ${req.originalUrl} - ${statusCode} ${message}`);
  }

  return failure(res, message, statusCode, data);
};

module.exports = { errorHandler, notFoundHandler };