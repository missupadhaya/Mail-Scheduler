const express = require('express');
const controller = require('../controllers/contactController');
const { authenticate } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');
const { uploadContactsFile } = require('../middlewares/upload');

const router = express.Router();

router.use(authenticate);

router.post('/upload', uploadContactsFile, controller.upload);
router.get('/', validate(schemas.listContacts, 'query'), controller.list);
router.patch('/:id', validate(schemas.updateContact), controller.update);
router.delete('/:id', controller.remove);

module.exports = router;