import { Router } from 'express';
import mongoose from 'mongoose';
import { areIndexesReady } from '../config/db.js';

const router = Router();

router.get('/health', (req, res) => {
  return res.status(200).json({
    success: true,
    data: {
      status: 'ok',
      uptimeSeconds: Math.floor(process.uptime()),
      timestamp: new Date().toISOString(),
    },
    meta: { requestId: req.id || null },
  });
});

router.get('/ready', (req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const indexesReady = areIndexesReady();
  const isReady = dbReady && indexesReady;
  const statusCode = isReady ? 200 : 503;

  return res.status(statusCode).json({
    success: isReady,
    data: {
      status: isReady ? 'ready' : 'not_ready',
      database: dbReady ? 'connected' : 'disconnected',
      indexes: indexesReady ? 'ready' : 'not_ready',
      timestamp: new Date().toISOString(),
    },
    meta: { requestId: req.id || null },
  });
});

export default router;
