const express = require('express');
const controller = require('../controllers/authController');
const { validate, schemas } = require('../middlewares/validate');
const { authenticate, authorizeRole } = require('../middlewares/auth');
const { loginLimiter } = require('../middlewares/rateLimiters');

const router = express.Router();

router.post('/signup', validate(schemas.signup), controller.signup);
router.post('/login', loginLimiter, validate(schemas.login), controller.login);
router.post('/refresh', validate(schemas.refresh), controller.refresh);
router.post('/logout', authenticate, controller.logout);
router.get('/users', authenticate, authorizeRole('Admin'), controller.listUsers);
router.patch('/users/:id/role', authenticate, authorizeRole('Admin'), controller.updateUserRole);

module.exports = router;