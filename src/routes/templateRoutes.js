const express = require('express');
const controller = require('../controllers/templateController');
const { authenticate, authorizeRole } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');

const router = express.Router();

router.use(authenticate);

router.get('/', authorizeRole('Admin', 'Editor', 'Viewer'), controller.list);
router.post('/', authorizeRole('Admin', 'Editor'), validate(schemas.createTemplate), controller.create);
router.put('/:id', authorizeRole('Admin', 'Editor'), validate(schemas.updateTemplate), controller.update);
router.delete('/:id', authorizeRole('Admin', 'Editor'), controller.remove);
router.post('/:id/preview', authorizeRole('Admin', 'Editor', 'Viewer'), validate(schemas.previewTemplate), controller.preview);

module.exports = router;