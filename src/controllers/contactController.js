const contactService = require('../services/contactService');
const { success } = require('../utils/response');

const upload = async (req, res) => {
  const summary = await contactService.importContacts(req.user.id, req.file.buffer);
  return success(res, summary, 'Upload processed');
};

const list = async (req, res) => {
  const result = await contactService.listContacts(req.user.id, req.validatedQuery);
  return success(res, result, 'Contacts retrieved');
};

const update = async (req, res) => {
  const contact = await contactService.updateContact(req.user.id, req.params.id, req.body);
  return success(res, contact, 'Contact updated');
};

const remove = async (req, res) => {
  await contactService.deleteContact(req.user.id, req.params.id);
  return success(res, null, 'Contact deleted');
};

module.exports = { upload, list, update, remove };