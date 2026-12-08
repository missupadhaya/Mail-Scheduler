// One command to run everything locally: starts a local MongoDB (data kept in ./.mongo-data)
// and then the app, using that database instead of the MONGODB_URI in .env.
// Usage: npm run start:local     (stop with Ctrl+C)
const path = require('path');
const fs = require('fs');
const { MongoMemoryServer } = require('mongodb-memory-server');

(async () => {
  const dbPath = path.join(__dirname, '..', '.mongo-data');
  fs.mkdirSync(dbPath, { recursive: true });
  await MongoMemoryServer.create({ instance: { port: 27017, dbPath, storageEngine: 'wiredTiger' } });
  process.env.MONGODB_URI = 'mongodb://127.0.0.1:27017/scheduled_email_system';
  console.log('Local MongoDB ready on port 27017. Starting the app...');
  require('../src/server'); // dotenv will not override MONGODB_URI because it is already set
})().catch((e) => {
  console.error('Could not start. Is another copy already running (port 27017 or 3000 busy)?\n', e.message);
  process.exit(1);
});