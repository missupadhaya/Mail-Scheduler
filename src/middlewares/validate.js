const Joi = require('joi');
const { isValidDateString } = require('../utils/dates');
const { isValidTimezone, DEFAULT_TIMEZONE, TIME_RE } = require('../utils/scheduleTime');

const email = Joi.string().trim().lowercase().email().max(254).required();

const birthdayRule = (value, helpers) => (isValidDateString(value) ? value : helpers.message('birthday must be a valid date in YYYY-MM-DD format'));

const objectId = Joi.string().hex().length(24).messages({ 'string.length': '{{#label}} must be a valid id', 'string.hex': '{{#label}} must be a valid id' });
const timezone = Joi.string().custom((v, h) => (isValidTimezone(v) ? v : h.message('timezone must be a valid IANA timezone, e.g. Asia/Kolkata')));
const daysOfWeek = Joi.array().items(Joi.number().integer().min(0).max(6)).min(1).max(7).unique();
const recipientFilter = Joi.object({
  type: Joi.string().valid('all', 'group', 'ids').required(),
  group: Joi.when('type', { is: 'group', then: Joi.string().trim().min(1).max(100).required(), otherwise: Joi.forbidden() }),
  contactIds: Joi.when('type', { is: 'ids', then: Joi.array().items(objectId).min(1).max(5000).unique().required(), otherwise: Joi.forbidden() }),
});
// Which time fields apply depends on the schedule type.
const scheduleFields = {
  templateId: objectId.required(),
  type: Joi.string().valid('daily', 'weekly', 'one-time').required(),
  time: Joi.when('type', {
    is: Joi.valid('daily', 'weekly'),
    then: Joi.string().pattern(TIME_RE).required().messages({ 'string.pattern.base': 'time must be in HH:mm (24h) format' }),
    otherwise: Joi.forbidden(),
  }),
  daysOfWeek: Joi.when('type', { is: 'weekly', then: daysOfWeek.required(), otherwise: Joi.forbidden() }),
  sendAt: Joi.when('type', { is: 'one-time', then: Joi.date().iso().required(), otherwise: Joi.forbidden() }),
  timezone: timezone.default(DEFAULT_TIMEZONE),
  recipientFilter: recipientFilter.default({ type: 'all' }),
};

const dateParam = Joi.string().custom((v, h) => (Number.isNaN(Date.parse(v)) ? h.message('must be a valid ISO date, e.g. 2026-12-02 or 2026-12-02T10:00:00Z') : v));

const schemas = {
  signup: Joi.object({
    name: Joi.string().trim().min(1).max(100).required(),
    email,
    password: Joi.string()
      .min(8)
      .max(72) // bcrypt ignores bytes beyond 72
      .pattern(/[A-Za-z]/, 'letter')
      .pattern(/\d/, 'number')
      .required()
      .messages({
        'string.pattern.name': 'password must contain at least one letter and one number',
      }),
  }),
  login: Joi.object({
    email,
    password: Joi.string().max(72).required(),
  }),
  refresh: Joi.object({
    refreshToken: Joi.string().required(),
  }),
  listContacts: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
    search: Joi.string().trim().max(100).allow(''),
    group: Joi.string().trim().max(100).allow(''),
  }),
  updateContact: Joi.object({
    name: Joi.string().trim().min(1).max(100),
    birthday: Joi.string().custom(birthdayRule, 'birthday').allow('', null),
    group: Joi.string().trim().max(100).allow('', null),
    unsubscribed: Joi.boolean(),
  })
    .min(1)
    .messages({ 'object.min': 'provide at least one of: name, birthday, group, unsubscribed' }),
  createTemplate: Joi.object({
    name: Joi.string().trim().min(1).max(100).required(),
    subject: Joi.string().trim().min(1).max(200).required(),
    body: Joi.string().min(1).max(20000).required(),
    type: Joi.string().valid('greeting', 'custom').required(),
  }),
  updateTemplate: Joi.object({
    name: Joi.string().trim().min(1).max(100),
    subject: Joi.string().trim().min(1).max(200),
    body: Joi.string().min(1).max(20000),
    type: Joi.string().valid('greeting', 'custom'),
  })
    .min(1)
    .messages({ 'object.min': 'provide at least one of: name, subject, body, type' }),
  previewTemplate: Joi.object({
    name: Joi.string().trim().max(100).allow(''),
    email: Joi.string().trim().max(254).allow(''),
    group: Joi.string().trim().max(100).allow(''),
  }),
  createSchedule: Joi.object(scheduleFields),
  updateSchedule: Joi.object({
    templateId: objectId,
    time: Joi.string().pattern(TIME_RE).messages({ 'string.pattern.base': 'time must be in HH:mm (24h) format' }),
    daysOfWeek: daysOfWeek,
    sendAt: Joi.date().iso(),
    timezone: timezone,
    recipientFilter: recipientFilter,
    isActive: Joi.boolean(),
  })
    .min(1)
    .messages({ 'object.min': 'provide at least one field to update' }),
  listLogs: Joi.object({
    scheduleId: objectId,
    status: Joi.string().valid('queued', 'sent', 'failed'),
    startDate: dateParam,
    endDate: dateParam,
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(20),
  }),
};

// Returns middleware validating req.body against the schema; replaces body with the sanitized value.
// source 'query' stores the result on req.validatedQuery (req.query is read-only in Express 5).
const validate = (schema, source = 'body') => (req, res, next) => {
  const { value, error } = schema.validate(req[source] || {}, { abortEarly: false, stripUnknown: true });
  if (error) return next(error); // errorHandler maps isJoi -> 400
  if (source === 'query') req.validatedQuery = value;
  else req[source] = value;
  return next();
};

module.exports = { validate, schemas };