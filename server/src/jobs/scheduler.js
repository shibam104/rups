import crypto from 'node:crypto';
import os from 'node:os';
import { logger as defaultLogger } from '../config/logger.js';
import { processNotificationBatch } from '../modules/notifications/notification.worker.js';
import { recoverStuckMediaDeletions } from '../modules/media/media.service.js';
import { expireOverdueReservations } from './expireReservations.job.js';
import {
  reconcileAmbiguousInitiations,
  reconcileOrphanProviderOrders,
  reconcileRefunds,
  reconcileWebhookEvents,
} from './reconcilePayments.job.js';
import { SchedulerLease } from './schedulerLease.model.js';

export const DEFAULT_SCHEDULER_LEASE_NAME = 'reconciliation_scheduler';
export const DEFAULT_SCHEDULER_LEASE_MS = 120_000;

function defaultOwnerId() {
  return `${os.hostname()}:${process.pid}:${crypto.randomUUID().slice(0, 8)}`;
}

/**
 * Atomically acquires a named MongoDB distributed scheduler lease using a unique
 * leaseToken fencing token. Safe under concurrent cold-start creation (no upsert E11000 leaks).
 */
export async function acquireSchedulerLease({
  leaseName = DEFAULT_SCHEDULER_LEASE_NAME,
  ownerId = defaultOwnerId(),
  leaseMs = DEFAULT_SCHEDULER_LEASE_MS,
  now = new Date(),
  model = SchedulerLease,
} = {}) {
  const leaseToken = crypto.randomUUID();
  const expiresAt = new Date(now.getTime() + leaseMs);

  const taken = await model.findOneAndUpdate(
    { _id: leaseName, expiresAt: { $lte: now } },
    {
      $set: {
        ownerId,
        leaseToken,
        acquiredAt: now,
        renewedAt: now,
        expiresAt,
      },
    },
    { returnDocument: 'after', lean: true }
  );

  if (taken) {
    return { acquired: true, leaseToken, ownerId, expiresAt: taken.expiresAt };
  }

  try {
    await model.create({
      _id: leaseName,
      ownerId,
      leaseToken,
      acquiredAt: now,
      renewedAt: now,
      expiresAt,
    });
    return { acquired: true, leaseToken, ownerId, expiresAt };
  } catch (err) {
    if (err?.code === 11000) {
      return { acquired: false, reason: 'held_by_other' };
    }
    throw err;
  }
}

/**
 * Renews an active lease strictly if BOTH leaseToken matches AND the lease has not
 * yet expired. A stale owner can never renew or extend a newer owner's lease.
 */
export async function renewSchedulerLease({
  leaseName = DEFAULT_SCHEDULER_LEASE_NAME,
  leaseToken,
  leaseMs = DEFAULT_SCHEDULER_LEASE_MS,
  now = new Date(),
  model = SchedulerLease,
} = {}) {
  if (!leaseToken) {
    return { renewed: false, reason: 'missing_token' };
  }
  const expiresAt = new Date(now.getTime() + leaseMs);
  const renewed = await model.findOneAndUpdate(
    { _id: leaseName, leaseToken, expiresAt: { $gt: now } },
    { $set: { renewedAt: now, expiresAt } },
    { returnDocument: 'after', lean: true }
  );

  if (!renewed) {
    return { renewed: false, reason: 'lease_lost' };
  }
  return { renewed: true, leaseToken, expiresAt: renewed.expiresAt };
}

/**
 * Releases a lease conditionally by exact leaseToken so a stale owner cannot clear
 * a newer owner's lease.
 */
export async function releaseSchedulerLease({
  leaseName = DEFAULT_SCHEDULER_LEASE_NAME,
  leaseToken,
  model = SchedulerLease,
} = {}) {
  if (!leaseToken) {
    return { released: false };
  }
  const res = await model.updateOne(
    { _id: leaseName, leaseToken },
    { $set: { ownerId: null, leaseToken: null, expiresAt: new Date(0) } }
  );
  return { released: (res.modifiedCount || 0) === 1 };
}

/**
 * Multi-instance-safe reconciliation scheduler coordinated by a fenced MongoDB
 * distributed lease (`scheduler_leases` collection) PLUS a local `activeRun` overlap guard.
 *
 * - Only one replica holding the valid lease executes each cycle globally.
 * - Long-running cycles renew the lease periodically via heartbeat timer.
 * - If lease renewal fails or the lease is stolen/lost, remaining tasks in the cycle
 *   stop immediately and the stale owner is fenced from releasing the new owner's lease.
 * - Lease-acquisition failures fail closed (cycle is skipped; never runs uncoordinated).
 * - Individual jobs retain their own atomic record-level fencing/idempotency guarantees.
 */
export function createReconciliationScheduler({
  intervalMs = 60_000,
  batchSize = 20,
  leaseName = DEFAULT_SCHEDULER_LEASE_NAME,
  leaseMs = DEFAULT_SCHEDULER_LEASE_MS,
  renewIntervalMs = null,
  ownerId = defaultOwnerId(),
  leaseModel = SchedulerLease,
  nowFn = () => new Date(),
  tasks = null,
  logger = defaultLogger,
} = {}) {
  const scheduledTasks = tasks ?? [
    {
      name: 'expireOverdueReservations',
      run: () => expireOverdueReservations({ batchSize }),
    },
    { name: 'reconcileWebhookEvents', run: () => reconcileWebhookEvents({ batchSize }) },
    {
      name: 'reconcileAmbiguousInitiations',
      run: () => reconcileAmbiguousInitiations({ batchSize }),
    },
    {
      name: 'reconcileOrphanProviderOrders',
      run: () => reconcileOrphanProviderOrders({ batchSize }),
    },
    {
      name: 'reconcileRefunds',
      run: () => reconcileRefunds({ batchSize }),
    },
    {
      name: 'processNotificationBatch',
      run: () => processNotificationBatch({ batchSize }),
    },
    {
      name: 'recoverStuckMediaDeletions',
      run: () => recoverStuckMediaDeletions({ batchSize }),
    },
  ];

  const effectiveRenewIntervalMs =
    renewIntervalMs ?? Math.max(1_000, Math.floor(leaseMs / 3));

  let timer = null;
  let stopped = false;
  let activeRun = null;
  let skippedOverlaps = 0;
  let skippedLeaseHeld = 0;
  let skippedLeaseErrors = 0;
  let leaseLostCount = 0;

  async function executeCycle() {
    let acquired;
    try {
      acquired = await acquireSchedulerLease({
        leaseName,
        ownerId,
        leaseMs,
        now: nowFn(),
        model: leaseModel,
      });
    } catch (err) {
      skippedLeaseErrors += 1;
      logger.error(
        { leaseName, ownerId, err: err?.message || 'Lease acquisition failed' },
        'Failed to acquire distributed scheduler lease; skipping cycle (fail-closed)'
      );
      return { skipped: 'lease_error' };
    }

    if (!acquired.acquired) {
      skippedLeaseHeld += 1;
      logger.info(
        { leaseName, ownerId, skippedLeaseHeld },
        'Skipping reconciliation cycle: distributed lease held by another instance'
      );
      return { skipped: 'lease_held' };
    }

    const leaseToken = acquired.leaseToken;
    let leaseLost = false;
    let renewing = false;
    let cycleFinished = false;
    let activeRenewalPromise = null;

    // Keep renewing the lease while the current cycle drains — even after stop()
    // sets stopped=true — so another replica cannot steal the lease mid-task.
    const heartbeat = setInterval(() => {
      if (cycleFinished || leaseLost || renewing) {
        return;
      }
      renewing = true;
      const renewalPromise = renewSchedulerLease({
        leaseName,
        leaseToken,
        leaseMs,
        now: nowFn(),
        model: leaseModel,
      })
        .then((result) => {
          if (!result.renewed && !cycleFinished) {
            leaseLost = true;
            leaseLostCount += 1;
            logger.warn(
              { leaseName, ownerId, reason: result.reason },
              'Distributed scheduler lease lost during renewal; halting remaining tasks'
            );
          }
        })
        .catch((err) => {
          if (!cycleFinished) {
            leaseLost = true;
            leaseLostCount += 1;
            logger.error(
              { leaseName, ownerId, err: err?.message || 'Lease renewal error' },
              'Distributed scheduler lease renewal failed; halting remaining tasks'
            );
          }
        })
        .finally(() => {
          renewing = false;
          if (activeRenewalPromise === renewalPromise) {
            activeRenewalPromise = null;
          }
        });
      activeRenewalPromise = renewalPromise;
    }, effectiveRenewIntervalMs);

    if (typeof heartbeat.unref === 'function') {
      heartbeat.unref();
    }

    const summary = {};
    try {
      for (const task of scheduledTasks) {
        if (stopped || leaseLost) {
          if (leaseLost) {
            summary._abortedReason = 'lease_lost';
          }
          break;
        }
        try {
          summary[task.name] = await task.run();
        } catch (err) {
          summary[task.name] = { error: err?.message || 'Task failed' };
          logger.error(
            { task: task.name, leaseName, ownerId, err: err?.message },
            'Reconciliation task failed'
          );
        }
      }
      logger.info({ leaseName, ownerId, summary }, 'Reconciliation cycle finished');
      return summary;
    } finally {
      cycleFinished = true;
      clearInterval(heartbeat);
      if (activeRenewalPromise) {
        await activeRenewalPromise.catch(() => {});
      }
      await releaseSchedulerLease({
        leaseName,
        leaseToken,
        model: leaseModel,
      }).catch((err) => {
        logger.warn(
          { leaseName, ownerId, err: err?.message || 'Lease release error' },
          'Failed to release distributed scheduler lease (will expire naturally)'
        );
      });
    }
  }

  function triggerRun() {
    if (stopped) {
      return Promise.resolve({ skipped: 'stopped' });
    }
    if (activeRun) {
      skippedOverlaps += 1;
      logger.warn({ leaseName, ownerId, skippedOverlaps }, 'Skipping overlapping reconciliation tick');
      return Promise.resolve({ skipped: 'overlap' });
    }

    activeRun = executeCycle().finally(() => {
      activeRun = null;
    });
    return activeRun;
  }

  function start() {
    if (timer || stopped) {
      return false;
    }
    timer = setInterval(() => {
      void triggerRun();
    }, intervalMs);
    if (typeof timer.unref === 'function') {
      timer.unref();
    }
    logger.info(
      { intervalMs, batchSize, leaseName, leaseMs, ownerId },
      'Reconciliation scheduler started with MongoDB distributed lease'
    );
    return true;
  }

  async function stop() {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (activeRun) {
      await activeRun;
    }
    logger.info(
      { leaseName, ownerId, skippedOverlaps, skippedLeaseHeld, skippedLeaseErrors, leaseLostCount },
      'Reconciliation scheduler stopped'
    );
  }

  return {
    start,
    stop,
    triggerRun,
    isRunning: () => activeRun !== null,
    isStarted: () => timer !== null,
    getSkippedOverlaps: () => skippedOverlaps,
    getSkippedLeaseHeld: () => skippedLeaseHeld,
    getSkippedLeaseErrors: () => skippedLeaseErrors,
    getLeaseLostCount: () => leaseLostCount,
    getOwnerId: () => ownerId,
  };
}
