const authService = require('../services/authService');
const { success } = require('../utils/response');

// Express 5 forwards rejected promises from async handlers to the error middleware.
const signup = async (req, res) => {
  const user = await authService.signup(req.body);
  return success(res, user, 'User registered successfully', 201);
};

const login = async (req, res) => {
  const result = await authService.login(req.body);
  return success(res, result, 'Login successful');
};

const refresh = async (req, res) => {
  const result = await authService.refresh(req.body);
  return success(res, result, 'Token refreshed');
};

const logout = async (req, res) => {
  await authService.logout(req.user.id);
  return success(res, null, 'Logged out successfully');
};

const listUsers = async (req, res) => {
  const users = await authService.listUsers();
  return success(res, users, 'Users retrieved');
};

const updateUserRole = async (req, res) => {
  const user = await authService.updateUserRole({
    targetUserId: req.params.id,
    newRole: req.body.role,
    requesterId: req.user.id,
  });
  return success(res, user, 'User role updated');
};

module.exports = { signup, login, refresh, logout, listUsers, updateUserRole };