// Starts a local MongoDB on 127.0.0.1:27017 (matches .env.example) without installing MongoDB.
// Data persists in ./.mongo-data. Usage: npm run dev:db   (keep it running, start the app in another terminal)
const path = require('path');
const fs = require('fs');
const { MongoMemoryServer } = require('mongodb-memory-server');

(async () => {
  const dbPath = path.join(__dirname, '..', '.mongo-data');
  fs.mkdirSync(dbPath, { recursive: true });
  const server = await MongoMemoryServer.create({ instance: { port: 27017, dbPath, storageEngine: 'wiredTiger' } });
  console.log(`MongoDB ready at ${server.getUri()} (data in ${dbPath})`);
  const stop = async () => { await server.stop({ doCleanup: false }); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
})().catch((e) => { console.error(e); process.exit(1); });