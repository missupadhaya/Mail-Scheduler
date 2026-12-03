const express = require('express');
const { unsubscribe } = require('../controllers/unsubscribeController');

const router = express.Router();

// Public: no authentication, the signed token is the credential.
router.get('/:token', unsubscribe);

module.exports = router;