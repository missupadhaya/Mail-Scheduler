const svc = require('../services/scheduleService');
const logService = require('../services/logService');
const { scopeToUser } = require('../middlewares/auth');
const { success } = require('../utils/response');

const list = async (req, res) => success(res, await svc.list(req.user.id), 'Schedules retrieved');
const create = async (req, res) => success(res, await svc.create(req.user.id, req.body), 'Schedule created', 201);
const update = async (req, res) => success(res, await svc.update(req.user.id, req.params.id, req.body), 'Schedule updated');
const remove = async (req, res) => {
  await svc.remove(req.user.id, req.params.id);
  return success(res, null, 'Schedule deleted');
};
const sendNow = async (req, res) => success(res, await svc.sendNow(req.user.id, req.params.id), 'Emails enqueued');

const stats = async (req, res) => success(res, await logService.stats(scopeToUser(req), req.params.id), 'Run stats retrieved');

module.exports = { list, create, update, remove, sendNow, stats };