const sendResponse = (res, statusCode, success, data = null, message = '') =>
  res.status(statusCode).json({ success, data, message });

const success = (res, data = null, message = 'OK', statusCode = 200) =>
  sendResponse(res, statusCode, true, data, message);

const failure = (res, message = 'Something went wrong', statusCode = 500, data = null) =>
  sendResponse(res, statusCode, false, data, message);

module.exports = { success, failure };