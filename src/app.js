const path = require('path');
const express = require('express');
const cors = require('cors');
const { success } = require('./utils/response');
const { errorHandler, notFoundHandler } = require('./middlewares/errorHandler');

const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, '..', 'public')));

app.get('/health', (req, res) =>
  success(res, { status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() }, 'Service is healthy')
);

app.use('/auth', require('./routes/authRoutes'));
app.use('/contacts', require('./routes/contactRoutes'));
app.use('/templates', require('./routes/templateRoutes'));
app.use('/schedules', require('./routes/scheduleRoutes'));
app.use('/logs', require('./routes/logRoutes'));
app.use('/unsubscribe', require('./routes/unsubscribeRoutes'));
// More feature routes (contacts, templates, schedules, ...) will be mounted here

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;