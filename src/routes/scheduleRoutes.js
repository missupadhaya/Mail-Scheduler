const express = require('express');
const controller = require('../controllers/scheduleController');
const { authenticate, authorizeRole } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');

const router = express.Router();

router.use(authenticate);

router.get('/', authorizeRole('Admin', 'Editor', 'Viewer'), controller.list);
router.post('/', authorizeRole('Admin', 'Editor'), validate(schemas.createSchedule), controller.create);
router.patch('/:id', authorizeRole('Admin', 'Editor'), validate(schemas.updateSchedule), controller.update);
router.delete('/:id', authorizeRole('Admin', 'Editor'), controller.remove);
router.post('/:id/send-now', authorizeRole('Admin', 'Editor'), controller.sendNow);
router.get('/:id/stats', authorizeRole('Admin', 'Editor', 'Viewer'), controller.stats);

module.exports = router;