const express = require('express');
const controller = require('../controllers/scheduleController');
const { authenticate } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');

const router = express.Router();

router.use(authenticate);

router.get('/', controller.list);
router.post('/', validate(schemas.createSchedule), controller.create);
router.patch('/:id', validate(schemas.updateSchedule), controller.update);
router.delete('/:id', controller.remove);
router.post('/:id/send-now', controller.sendNow);
router.get('/:id/stats', controller.stats);

module.exports = router;