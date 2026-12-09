const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const AppError = require('../utils/AppError');
const logger = require('../config/logger');
const { ensureDefaultTemplates } = require('./templateService');

const ACCESS_TTL = '15m';
const REFRESH_TTL = '7d';
const SALT_ROUNDS = 10;
const ALLOWED_ROLES = ['Admin', 'Editor', 'Viewer'];
// Used to keep login timing similar when the email doesn't exist.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-1', SALT_ROUNDS);

// Refresh tokens are stored hashed so a DB leak doesn't expose usable tokens.
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');

const signAccessToken = (user) =>
  jwt.sign({ role: user.role }, process.env.JWT_ACCESS_SECRET, { subject: String(user._id), expiresIn: ACCESS_TTL });

const signRefreshToken = (user) =>
  jwt.sign({ jti: crypto.randomUUID() }, process.env.JWT_REFRESH_SECRET, {
    subject: String(user._id),
    expiresIn: REFRESH_TTL,
  });

const toPublicUser = (user) => ({
  id: String(user._id),
  name: user.name,
  email: user.email,
  role: user.role,
  createdAt: user.createdAt,
});

const signup = async ({ name, email, password }) => {
  if (await User.findOne({ email })) throw new AppError('Email already registered', 409);
  const passwordHash = await bcrypt.hash(password, SALT_ROUNDS);
  try {
    const user = await User.create({ name, email, passwordHash });
    try {
      await ensureDefaultTemplates(user._id);
    } catch (err) {
      // Don't fail signup over seeding; scripts/seedDefaultTemplates.js can backfill.
      logger.error(`Failed to seed default templates for user ${user._id}: ${err.message}`);
    }
    return toPublicUser(user);
  } catch (err) {
    if (err.code === 11000) throw new AppError('Email already registered', 409); // race condition
    throw err;
  }
};

const login = async ({ email, password }) => {
  const user = await User.findOne({ email });
  const ok = await bcrypt.compare(password, user ? user.passwordHash : DUMMY_HASH);
  if (!user || !ok) throw new AppError('Invalid email or password', 401);

  const accessToken = signAccessToken(user);
  const refreshToken = signRefreshToken(user);
  user.refreshToken = hashToken(refreshToken);
  await user.save();
  return { accessToken, refreshToken, user: toPublicUser(user) };
};

const refresh = async ({ refreshToken }) => {
  let payload;
  try {
    payload = jwt.verify(refreshToken, process.env.JWT_REFRESH_SECRET);
  } catch (err) {
    throw new AppError('Invalid or expired refresh token', 401);
  }
  const user = await User.findById(payload.sub);
  if (!user || !user.refreshToken || user.refreshToken !== hashToken(refreshToken)) {
    throw new AppError('Invalid or expired refresh token', 401);
  }
  return { accessToken: signAccessToken(user) };
};

const logout = async (userId) => {
  await User.updateOne({ _id: userId }, { $unset: { refreshToken: 1 } });
};

const listUsers = async () => {
  const users = await User.find().select('-passwordHash -refreshToken').sort({ createdAt: -1 }).lean();
  return users.map(toPublicUser);
};

const updateUserRole = async ({ targetUserId, newRole, requesterId }) => {
  if (!ALLOWED_ROLES.includes(newRole)) {
    throw new AppError(`Invalid role. Must be one of: ${ALLOWED_ROLES.join(', ')}`, 400);
  }
  if (String(targetUserId) === String(requesterId)) {
    throw new AppError('Admins cannot change their own role', 400);
  }
  const user = await User.findByIdAndUpdate(
    targetUserId,
    { role: newRole },
    { new: true, runValidators: true }
  );
  if (!user) throw new AppError('User not found', 404);
  return toPublicUser(user);
};

module.exports = { signup, login, refresh, logout, listUsers, updateUserRole };