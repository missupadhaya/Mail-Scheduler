const logService = require('../services/logService');
const { scopeToUser } = require('../middlewares/auth');
const { success } = require('../utils/response');

const list = async (req, res) => success(res, await logService.list(scopeToUser(req), req.validatedQuery), 'Logs retrieved');

module.exports = { list };