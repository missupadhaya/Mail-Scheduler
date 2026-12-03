const express = require('express');
const controller = require('../controllers/templateController');
const { authenticate } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');

const router = express.Router();

router.use(authenticate);

router.get('/', controller.list);
router.post('/', validate(schemas.createTemplate), controller.create);
router.put('/:id', validate(schemas.updateTemplate), controller.update);
router.delete('/:id', controller.remove);
router.post('/:id/preview', validate(schemas.previewTemplate), controller.preview);

module.exports = router;