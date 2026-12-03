const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

let server;

// Connects to a throwaway in-memory MongoDB and builds the indexes of every registered model.
// Require your models BEFORE calling this.
const connect = async () => {
  server = await MongoMemoryServer.create();
  await mongoose.connect(server.getUri());
  await Promise.all(mongoose.modelNames().map((n) => mongoose.model(n).init()));
};

const clear = async () => {
  await Promise.all(Object.values(mongoose.connection.collections).map((c) => c.deleteMany({})));
};

const disconnect = async () => {
  await mongoose.disconnect();
  if (server) await server.stop();
};

module.exports = { connect, clear, disconnect };