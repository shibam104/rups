import mongoose from 'mongoose';
import { logger } from './logger.js';

let indexesReady = false;

export function areIndexesReady() {
  return indexesReady;
}

export function setIndexesReady(ready) {
  indexesReady = Boolean(ready);
}

/**
 * Verifies the connected MongoDB deployment supports multi-document transactions
 * (i.e. replica set or sharded cluster). Throws immediately if standalone or unavailable.
 */
export async function verifyTransactionSupport(connection = mongoose.connection) {
  if (!connection || connection.readyState !== 1 || !connection.db) {
    throw new Error('MongoDB connection is not ready to verify transaction support');
  }

  let helloResult;
  try {
    helloResult = await connection.db.admin().command({ hello: 1 });
  } catch (err) {
    throw new Error(`Failed to inspect MongoDB topology for transaction support: ${err.message}`);
  }

  const isReplicaSet = Boolean(helloResult?.setName);
  const isMongos = helloResult?.msg === 'isdbgrid';
  const hasLogicalSessions = helloResult?.logicalSessionTimeoutMinutes != null;

  if ((!isReplicaSet && !isMongos) || !hasLogicalSessions) {
    throw new Error(
      'MongoDB deployment does not support multi-document transactions. A replica set or mongos cluster is required.'
    );
  }

  return {
    topology: isMongos ? 'mongos' : 'replicaSet',
    setName: helloResult.setName || null,
  };
}

export async function connectDB(uri) {
  mongoose.set('strictQuery', true);
  indexesReady = false;

  const autoIndex = process.env.NODE_ENV !== 'production';
  await mongoose.connect(uri, {
    serverSelectionTimeoutMS: 10000,
    autoIndex,
  });

  try {
    const topologyInfo = await verifyTransactionSupport(mongoose.connection);
    // In production (autoIndex disabled), readiness stays false until ensureDatabaseIndexes() completes.
    indexesReady = autoIndex;
    logger.info(
      { topology: topologyInfo.topology, setName: topologyInfo.setName, autoIndex },
      'MongoDB connected with transaction support verified'
    );
    return mongoose.connection;
  } catch (err) {
    indexesReady = false;
    await mongoose.disconnect().catch(() => {});
    throw err;
  }
}

export async function disconnectDB() {
  indexesReady = false;
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected');
  }
}
