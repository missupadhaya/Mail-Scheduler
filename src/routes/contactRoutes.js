const express = require('express');
const controller = require('../controllers/contactController');
const { authenticate, authorizeRole } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');
const { uploadContactsFile } = require('../middlewares/upload');

const router = express.Router();

router.use(authenticate);

router.post('/upload', authorizeRole('Admin', 'Editor'), uploadContactsFile, controller.upload);
router.get('/', authorizeRole('Admin', 'Editor', 'Viewer'), validate(schemas.listContacts, 'query'), controller.list);
router.patch('/:id', authorizeRole('Admin', 'Editor'), validate(schemas.updateContact), controller.update);
router.delete('/:id', authorizeRole('Admin', 'Editor'), controller.remove);

module.exports = router;