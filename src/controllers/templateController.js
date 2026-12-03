const svc = require('../services/templateService');
const { success } = require('../utils/response');

const list = async (req, res) => success(res, await svc.list(req.user.id), 'Templates retrieved');
const create = async (req, res) => success(res, await svc.create(req.user.id, req.body), 'Template created', 201);
const update = async (req, res) => success(res, await svc.update(req.user.id, req.params.id, req.body), 'Template updated');
const remove = async (req, res) => {
  await svc.remove(req.user.id, req.params.id);
  return success(res, null, 'Template deleted');
};
const preview = async (req, res) => success(res, await svc.preview(req.user.id, req.params.id, req.body), 'Preview rendered');

module.exports = { list, create, update, remove, preview };