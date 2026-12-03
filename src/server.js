require('dotenv').config();
const mongoose = require('mongoose');
const app = require('./app');
const connectDB = require('./config/db');
const logger = require('./config/logger');
const mailer = require('./config/mailer');
const scheduler = require('./jobs/scheduler');
const worker = require('./jobs/worker');

const PORT = process.env.PORT || 3000;
let server;

// Background jobs never run under tests; set ENABLE_JOBS=false for an API-only instance.
const jobsEnabled = () => process.env.NODE_ENV !== 'test' && process.env.ENABLE_JOBS !== 'false';

const start = async () => {
  try {
    await connectDB();
  } catch (err) {
    logger.error(`Failed to connect to MongoDB: ${err.message}`);
    process.exit(1);
  }
  server = app.listen(PORT, () => logger.info(`Server listening on port ${PORT}`));
  if (jobsEnabled()) {
    scheduler.start();
    worker.start();
  }
};

const shutdown = async (signal) => {
  logger.info(`${signal} received, shutting down`);
  scheduler.stop();
  await worker.stop(); // let an in-flight batch finish
  if (server) server.close();
  mailer.closeTransporter();
  await mongoose.disconnect();
  process.exit(0);
};
['SIGINT', 'SIGTERM'].forEach((s) => process.on(s, () => shutdown(s)));

process.on('unhandledRejection', (reason) => logger.error('Unhandled rejection', { reason: String(reason) }));
process.on('uncaughtException', (err) => {
  logger.error('Uncaught exception', { stack: err.stack });
  process.exit(1);
});

start();