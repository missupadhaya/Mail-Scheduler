const express = require('express');
const controller = require('../controllers/logController');
const { authenticate } = require('../middlewares/auth');
const { validate, schemas } = require('../middlewares/validate');

const router = express.Router();

router.get('/', authenticate, validate(schemas.listLogs, 'query'), controller.list);

module.exports = router;