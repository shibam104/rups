import crypto from 'node:crypto';
import mongoose from 'mongoose';
import sharp from 'sharp';
import { getEnv } from '../../config/env.js';
import { getCloudinary } from '../../config/cloudinary.js';
import { logger } from '../../config/logger.js';
import { AppError } from '../../utils/AppError.js';
import { Product } from '../products/product.model.js';
import { ProductVariant } from '../products/productVariant.model.js';
import { Category } from '../categories/category.model.js';
import { Brand } from '../brands/brand.model.js';
import { MediaAsset } from './mediaAsset.model.js';

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_IMAGE_DIMENSION = 6000; // px
export const MAX_IMAGE_PIXELS = 25_000_000; // 25 MP decompression-bomb guard

export const ALLOWED_MIME_FORMATS = Object.freeze({
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
});

function normalizeProviderFormat(format) {
  if (!format || typeof format !== 'string') return null;
  const lower = format.trim().toLowerCase();
  return lower === 'jpg' ? 'jpeg' : lower;
}

/**
 * Inspects binary magic bytes to quickly detect actual image format.
 * Supports JPEG, PNG, and WebP only. Returns null for everything else (including SVG).
 */
export function detectImageFormatFromBuffer(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) {
    return null;
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'jpeg';
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return 'png';
  }

  // WebP: "RIFF" at offset 0..3 and "WEBP" at offset 8..11
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  return null;
}

/**
 * Fully decodes the image buffer using sharp to reject truncated, corrupted,
 * malformed, or decompression-bomb images and returns verified dimensions.
 */
async function decodeAndValidateImage(buffer, declaredFormat) {
  const detectedFormat = detectImageFormatFromBuffer(buffer);
  if (!detectedFormat) {
    throw new AppError(
      'INVALID_IMAGE_SIGNATURE',
      'Uploaded file content does not match a valid JPEG, PNG, or WebP image signature',
      400
    );
  }

  if (detectedFormat !== declaredFormat) {
    throw new AppError(
      'MIME_SIGNATURE_MISMATCH',
      `Declared MIME type does not match actual image format (${detectedFormat})`,
      400
    );
  }

  let metadata;
  try {
    const image = sharp(buffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: 'error',
    });
    metadata = await image.metadata();
  } catch (err) {
    const msg = err?.message || '';
    if (/pixel limit/i.test(msg)) {
      throw new AppError(
        'IMAGE_DIMENSIONS_EXCEEDED',
        `Image exceeds maximum allowed pixel count (${MAX_IMAGE_PIXELS} pixels)`,
        400
      );
    }
    throw new AppError(
      'INVALID_IMAGE_DATA',
      'Image could not be decoded or appears malformed',
      400
    );
  }

  const decodedFormat = normalizeProviderFormat(metadata?.format);
  if (!decodedFormat || decodedFormat !== declaredFormat) {
    throw new AppError(
      'INVALID_IMAGE_SIGNATURE',
      'Decoded image format does not match declared MIME type',
      400
    );
  }

  const { width, height } = metadata;
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    throw new AppError('INVALID_IMAGE_DIMENSIONS', 'Image dimensions are invalid', 400);
  }

  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    throw new AppError(
      'IMAGE_DIMENSIONS_EXCEEDED',
      `Image dimensions exceed maximum allowed size (${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION}px)`,
      400
    );
  }

  if (width * height > MAX_IMAGE_PIXELS) {
    throw new AppError(
      'IMAGE_DIMENSIONS_EXCEEDED',
      `Image exceeds maximum allowed pixel count (${MAX_IMAGE_PIXELS} pixels)`,
      400
    );
  }

  // Force full pixel decode (rejects truncated/corrupted JPEG, PNG, and WebP payloads)
  try {
    await sharp(buffer, {
      limitInputPixels: MAX_IMAGE_PIXELS,
      failOn: 'error',
    }).toBuffer({ resolveWithObject: true });
  } catch (_err) {
    throw new AppError(
      'INVALID_IMAGE_DATA',
      'Image data is truncated, corrupted, or undecodable',
      400
    );
  }

  return { format: decodedFormat, width, height };
}

export function isManagedPublicId(publicId, envPrefix = getEnv().cloudinaryEnvPrefix) {
  if (typeof publicId !== 'string') return false;
  const pattern = new RegExp(`^${envPrefix}/(products|categories|brands)/[a-zA-Z0-9_-]+$`);
  return pattern.test(publicId);
}

/**
 * Parses and strictly validates that a Cloudinary delivery URL:
 * - Uses HTTPS
 * - Uses hostname `res.cloudinary.com`
 * - Belongs to the configured CLOUDINARY_CLOUD_NAME
 * - Identifies the exact same asset publicId as expectedPublicId
 * - Lives in the expected environment & purpose folder
 */
export function parseAndValidateCloudinaryUrl(rawUrl, expectedPublicId, expectedPurpose = null) {
  const env = getEnv();

  if (typeof expectedPublicId !== 'string') {
    throw new AppError('INVALID_MEDIA_REFERENCE', 'Invalid media publicId', 400);
  }

  if (expectedPurpose) {
    const purposePattern = new RegExp(
      `^${env.cloudinaryEnvPrefix}/${expectedPurpose}/[a-zA-Z0-9_-]+$`
    );
    if (!purposePattern.test(expectedPublicId)) {
      throw new AppError(
        'INVALID_MEDIA_REFERENCE',
        `Media publicId must belong to ${env.cloudinaryEnvPrefix}/${expectedPurpose}/`,
        400
      );
    }
  } else if (!isManagedPublicId(expectedPublicId, env.cloudinaryEnvPrefix)) {
    throw new AppError(
      'INVALID_PUBLIC_ID',
      'Asset publicId does not belong to this application environment managed folders',
      400
    );
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new AppError('INVALID_MEDIA_REFERENCE', 'Media URL is not a valid URL', 400);
  }

  if (parsed.protocol !== 'https:') {
    throw new AppError('INVALID_MEDIA_REFERENCE', 'Media URL must use HTTPS', 400);
  }

  if (parsed.hostname !== 'res.cloudinary.com') {
    throw new AppError(
      'INVALID_MEDIA_REFERENCE',
      'Media URL must use the res.cloudinary.com delivery hostname',
      400
    );
  }

  const requiredPrefix = `/${env.CLOUDINARY_CLOUD_NAME}/image/upload/`;
  if (!parsed.pathname.startsWith(requiredPrefix)) {
    throw new AppError(
      'INVALID_MEDIA_REFERENCE',
      'Media URL does not belong to the configured Cloudinary cloud account',
      400
    );
  }

  let remainder = parsed.pathname.slice(requiredPrefix.length);
  // Strip optional Cloudinary version segment (e.g., v1700000000/)
  remainder = remainder.replace(/^v\d+\//, '');
  // Strip optional image extension
  const urlPublicId = remainder.replace(/\.(jpe?g|png|webp)$/i, '');

  if (urlPublicId !== expectedPublicId) {
    throw new AppError(
      'INVALID_MEDIA_REFERENCE',
      'Media URL and publicId do not identify the same Cloudinary asset',
      400
    );
  }

  return parsed.toString();
}

function uploadBufferToCloudinary(cloudinary, buffer, options) {
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(options, (err, result) => {
      if (err) {
        return reject(err);
      }
      return resolve(result);
    });
    stream.end(buffer);
  });
}

export async function uploadImage(file, purpose) {
  if (!file || !Buffer.isBuffer(file.buffer)) {
    throw new AppError('FILE_REQUIRED', 'An image file is required', 400);
  }

  if (file.size > MAX_IMAGE_BYTES || file.buffer.length > MAX_IMAGE_BYTES) {
    throw new AppError('PAYLOAD_TOO_LARGE', 'Image file exceeds the 5 MB size limit', 413);
  }

  const declaredFormat = ALLOWED_MIME_FORMATS[file.mimetype];
  if (!declaredFormat) {
    throw new AppError(
      'UNSUPPORTED_MEDIA_TYPE',
      'Only JPEG, PNG, and WebP images are allowed (SVG is not permitted)',
      415
    );
  }

  const decoded = await decodeAndValidateImage(file.buffer, declaredFormat);

  const env = getEnv();
  const folder = `${env.cloudinaryEnvPrefix}/${purpose}`;
  const publicIdStem = crypto.randomUUID();
  const expectedFullPublicId = `${folder}/${publicIdStem}`;
  const cloudinary = getCloudinary();

  let result;
  try {
    result = await uploadBufferToCloudinary(cloudinary, file.buffer, {
      folder,
      public_id: publicIdStem,
      resource_type: 'image',
      overwrite: false,
      unique_filename: false,
    });
  } catch (err) {
    throw new AppError(
      'MEDIA_UPLOAD_FAILED',
      'Failed to upload image to media storage',
      502,
      env.isProduction ? undefined : [{ reason: err?.message || 'Cloudinary upload error' }]
    );
  }

  async function cleanupExpectedAsset(reason) {
    try {
      await cloudinary.uploader.destroy(expectedFullPublicId, {
        resource_type: 'image',
        invalidate: true,
      });
    } catch (cleanupErr) {
      logger.warn(
        {
          publicId: expectedFullPublicId,
          reason,
          err: cleanupErr?.message || 'Cloudinary cleanup failed',
        },
        'Best-effort Cloudinary orphan cleanup failed'
      );
    }
  }

  // Strictly validate provider response before registering.
  // Never call destroy() on an unexpected/untrusted public_id.
  const returnedPublicId = result?.public_id;
  if (returnedPublicId !== expectedFullPublicId) {
    throw new AppError(
      'INVALID_PROVIDER_RESPONSE',
      'Media storage returned an unexpected publicId',
      502
    );
  }

  let validatedUrl;
  try {
    validatedUrl = parseAndValidateCloudinaryUrl(result?.secure_url, returnedPublicId, purpose);
  } catch {
    await cleanupExpectedAsset('invalid_delivery_url');
    throw new AppError(
      'INVALID_PROVIDER_RESPONSE',
      'Media storage returned an invalid delivery URL',
      502
    );
  }

  const providerFormat = normalizeProviderFormat(result?.format);
  if (!providerFormat || providerFormat !== decoded.format) {
    await cleanupExpectedAsset('format_mismatch');
    throw new AppError(
      'INVALID_PROVIDER_RESPONSE',
      'Media storage returned an unexpected image format',
      502
    );
  }

  const bytes = Number.isInteger(result?.bytes) && result.bytes > 0 ? result.bytes : file.buffer.length;

  try {
    await MediaAsset.create({
      publicId: returnedPublicId,
      url: validatedUrl,
      purpose,
      environment: env.cloudinaryEnvPrefix,
      format: decoded.format,
      width: decoded.width,
      height: decoded.height,
      bytes,
      status: 'AVAILABLE',
      deleteToken: null,
    });
  } catch (err) {
    await cleanupExpectedAsset('registry_create_failed');
    throw err;
  }

  return {
    url: validatedUrl,
    publicId: returnedPublicId,
    format: decoded.format,
    width: decoded.width,
    height: decoded.height,
    bytes,
  };
}

/**
 * Validates and acquires a transactional write lock on every referenced media_assets
 * record inside the caller's MongoDB transaction. Guarantees an asset cannot be
 * attached if it does not exist, belongs to another cloud/env/purpose, or is DELETING.
 */
export async function assertAndLockMediaAssets(images, expectedPurpose, dbSession) {
  if (!Array.isArray(images) || images.length === 0) {
    return;
  }

  const env = getEnv();
  // Deduplicate and sort lexicographically by publicId to prevent deadlocks
  const uniqueByPublicId = new Map();
  for (const img of images) {
    if (!img) continue;
    parseAndValidateCloudinaryUrl(img.url, img.publicId, expectedPurpose);
    uniqueByPublicId.set(img.publicId, img);
  }

  const sortedPublicIds = [...uniqueByPublicId.keys()].sort();
  const now = new Date();

  for (const publicId of sortedPublicIds) {
    const locked = await MediaAsset.findOneAndUpdate(
      {
        publicId,
        environment: env.cloudinaryEnvPrefix,
        purpose: expectedPurpose,
        status: 'AVAILABLE',
      },
      { $set: { updatedAt: now } },
      { returnDocument: 'after', session: dbSession }
    ).lean();

    if (!locked) {
      const existing = await MediaAsset.findOne({ publicId }).session(dbSession).lean();
      if (!existing) {
        throw new AppError(
          'MEDIA_ASSET_NOT_FOUND',
          `Media asset "${publicId}" is not registered in media_assets`,
          400
        );
      }
      if (existing.status === 'DELETING') {
        throw new AppError(
          'MEDIA_ASSET_DELETING',
          `Media asset "${publicId}" is currently being deleted and cannot be attached`,
          409
        );
      }
      throw new AppError(
        'INVALID_MEDIA_REFERENCE',
        `Media asset "${publicId}" does not match the expected environment or purpose (${expectedPurpose})`,
        400
      );
    }
  }
}

/**
 * Checks sequentially inside the same MongoDB transaction session whether any
 * persisted entity (including inactive and archived records) references the
 * given Cloudinary publicId. MongoDB does not support parallel operations on one session.
 */
async function findAssetReference(publicId, dbSession) {
  const productRef = await Product.exists({ 'images.publicId': publicId }).session(dbSession);
  if (productRef) return 'product';

  const variantRef = await ProductVariant.exists({ 'images.publicId': publicId }).session(dbSession);
  if (variantRef) return 'product_variant';

  const categoryRef = await Category.exists({ 'image.publicId': publicId }).session(dbSession);
  if (categoryRef) return 'category';

  const brandRef = await Brand.exists({ 'logo.publicId': publicId }).session(dbSession);
  if (brandRef) return 'brand';

  return null;
}

export async function deleteImage(publicId) {
  const env = getEnv();
  if (!isManagedPublicId(publicId, env.cloudinaryEnvPrefix)) {
    throw new AppError(
      'INVALID_PUBLIC_ID',
      'Asset publicId does not belong to this application environment managed folders',
      400
    );
  }

  // Phase A (Transactional): claim deletion with unique deleteToken + lease and verify zero references
  const deleteToken = crypto.randomUUID();
  const claimNow = new Date();
  const leaseExpiresAt = new Date(claimNow.getTime() + env.MEDIA_RECOVERY_STALE_MS);
  let claimedAsset = null;
  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      claimedAsset = null;
      const claimed = await MediaAsset.findOneAndUpdate(
        {
          publicId,
          environment: env.cloudinaryEnvPrefix,
          status: 'AVAILABLE',
        },
        {
          $set: {
            status: 'DELETING',
            deleteToken,
            deleteClaimedAt: claimNow,
            deleteLeaseExpiresAt: leaseExpiresAt,
            deleteAttemptCount: 1,
            deleteNextRetryAt: null,
            deleteLastErrorCode: null,
            deleteLastErrorMessage: null,
            deleteLastOutcomeAmbiguous: false,
            deleteNeedsManualReview: false,
          },
        },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!claimed) {
        const existing = await MediaAsset.findOne({ publicId }).session(dbSession).lean();
        if (!existing) {
          throw new AppError('MEDIA_NOT_FOUND', 'Media asset not found in registry', 404);
        }
        throw new AppError(
          'MEDIA_DELETE_IN_PROGRESS',
          'Media asset deletion is already in progress',
          409
        );
      }

      const referencedBy = await findAssetReference(publicId, dbSession);
      if (referencedBy) {
        throw new AppError(
          'MEDIA_ASSET_IN_USE',
          `Cannot delete asset because it is currently referenced by a ${referencedBy}`,
          409,
          [{ referencedBy }]
        );
      }

      claimedAsset = claimed;
    });
  } finally {
    await dbSession.endSession();
  }

  // Phase B (External API call OUTSIDE MongoDB transaction)
  const cloudinary = getCloudinary();
  const fencedFilter = {
    _id: claimedAsset._id,
    publicId,
    status: 'DELETING',
    deleteToken,
  };
  let result;
  try {
    result = await cloudinary.uploader.destroy(publicId, {
      resource_type: 'image',
      invalidate: true,
    });
  } catch (err) {
    const classified = classifyCloudinaryDeleteError(err);
    const transition = await persistFencedDeleteFailure({
      filter: fencedFilter,
      attemptCount: claimedAsset.deleteAttemptCount,
      maxAttempts: env.MEDIA_RECOVERY_MAX_ATTEMPTS,
      classified,
      now: new Date(),
    });

    if (transition.outcome === 'LEASE_LOST') {
      throw new AppError(
        'MEDIA_DELETE_CONFLICT',
        'Media asset deletion claim was superseded by another operation',
        409
      );
    }

    if (!classified.ambiguous) {
      throw new AppError(
        'MEDIA_DELETE_FAILED',
        'Media storage rejected asset deletion; asset has been flagged for manual review',
        502,
        env.suppressErrorDetails ? undefined : [{ reason: classified.errorMessage }]
      );
    }

    throw new AppError(
      'MEDIA_DELETE_AMBIGUOUS',
      'Media storage deletion outcome is ambiguous and requires recovery before retrying',
      503,
      env.suppressErrorDetails ? undefined : [{ reason: classified.errorMessage }]
    );
  }

  if (result?.result === 'not found') {
    const delRes = await MediaAsset.deleteOne(fencedFilter);
    if (delRes.deletedCount === 0) {
      logger.warn(
        { publicId, assetId: claimedAsset._id.toString() },
        'Media delete lease lost before removing not-found registry record'
      );
      throw new AppError(
        'MEDIA_DELETE_CONFLICT',
        'Media asset deletion claim was superseded by another operation',
        409
      );
    }
    throw new AppError('MEDIA_NOT_FOUND', 'Media asset not found in storage', 404);
  }

  if (result?.result !== 'ok') {
    const transition = await persistFencedDeleteFailure({
      filter: fencedFilter,
      attemptCount: claimedAsset.deleteAttemptCount,
      maxAttempts: env.MEDIA_RECOVERY_MAX_ATTEMPTS,
      classified: buildUnexpectedProviderResponseClassification(result),
      now: new Date(),
    });

    if (transition.outcome === 'LEASE_LOST') {
      throw new AppError(
        'MEDIA_DELETE_CONFLICT',
        'Media asset deletion claim was superseded by another operation',
        409
      );
    }

    throw new AppError(
      'MEDIA_DELETE_AMBIGUOUS',
      'Media storage returned an unexpected deletion response; asset has been scheduled for recovery',
      503
    );
  }

  // Phase C: finalize registry record removal using exact deleteToken fence
  const delRes = await MediaAsset.deleteOne(fencedFilter);
  if (delRes.deletedCount === 0) {
    logger.warn(
      { publicId, assetId: claimedAsset._id.toString() },
      'Media delete lease lost before finalizing confirmed ok deletion'
    );
    throw new AppError(
      'MEDIA_DELETE_CONFLICT',
      'Media asset deletion claim was superseded by another operation',
      409
    );
  }
  return { deleted: true, publicId };
}

const MEDIA_RETRY_BASE_MS = 30_000;
const MEDIA_RETRY_MAX_MS = 30 * 60_000;
const AMBIGUOUS_ERROR_CODES = new Set([
  'ETIMEDOUT',
  'ECONNABORTED',
  'ESOCKETTIMEDOUT',
  'ECONNRESET',
  'EPIPE',
  'ENOTFOUND',
  'EAI_AGAIN',
]);

export function computeMediaRetryDelayMs(attemptCount, { random = Math.random } = {}) {
  const exp = Math.min(
    MEDIA_RETRY_BASE_MS * Math.pow(2, Math.max(0, attemptCount - 1)),
    MEDIA_RETRY_MAX_MS
  );
  const jitterBound = Math.min(10_000, Math.floor(exp * 0.25));
  const jitter = Math.floor(Math.max(0, Math.min(1, random())) * jitterBound);
  return Math.min(exp + jitter, MEDIA_RETRY_MAX_MS);
}

export function classifyCloudinaryDeleteError(err) {
  const code = typeof err?.code === 'string' ? err.code.toUpperCase() : '';
  const status =
    err?.http_code ?? err?.error?.http_code ?? err?.statusCode ?? err?.status ?? null;
  const rawMessage = err?.error?.message || err?.message || code || 'Cloudinary delete error';
  const safeMessage = String(rawMessage).slice(0, 300);

  if (AMBIGUOUS_ERROR_CODES.has(code)) {
    return {
      ambiguous: true,
      errorCode: code,
      errorMessage: safeMessage,
    };
  }

  if (Number.isInteger(status)) {
    if (status === 408 || status === 429 || status >= 500) {
      return {
        ambiguous: true,
        errorCode: `CLOUDINARY_HTTP_${status}`,
        errorMessage: safeMessage,
      };
    }
    if (status >= 400 && status < 500) {
      return {
        ambiguous: false,
        errorCode: `CLOUDINARY_HTTP_${status}`,
        errorMessage: safeMessage,
      };
    }
  }

  // No clear HTTP 4xx status => treat as ambiguous (remote deletion may have succeeded)
  return {
    ambiguous: true,
    errorCode: code || 'CLOUDINARY_AMBIGUOUS_ERROR',
    errorMessage: safeMessage,
  };
}

function buildUnexpectedProviderResponseClassification(result) {
  return {
    ambiguous: true,
    errorCode: 'UNEXPECTED_PROVIDER_RESPONSE',
    errorMessage: `Unexpected Cloudinary destroy result: ${String(result?.result ?? 'missing').slice(0, 80)}`,
  };
}

/**
 * Shared fenced failure/ambiguity transition helper used by both synchronous
 * deleteImage() and background recoverStuckMediaDeletions().
 * Never restores AVAILABLE.
 */
async function persistFencedDeleteFailure({
  filter,
  attemptCount,
  maxAttempts,
  classified,
  now = new Date(),
  random = Math.random,
}) {
  if (!classified.ambiguous) {
    const res = await MediaAsset.updateOne(filter, {
      $set: {
        deleteNeedsManualReview: true,
        deleteToken: null,
        deleteLeaseExpiresAt: null,
        deleteNextRetryAt: null,
        deleteLastErrorCode: classified.errorCode,
        deleteLastErrorMessage: classified.errorMessage,
        deleteLastOutcomeAmbiguous: false,
      },
    });
    if (res.matchedCount === 0) {
      logger.warn(
        {
          publicId: filter.publicId,
          assetId: filter._id?.toString(),
          errorCode: classified.errorCode,
        },
        'Media delete lease lost before persisting definite rejection'
      );
      return { outcome: 'LEASE_LOST' };
    }
    return { outcome: 'MANUAL_REVIEW', reason: classified.errorCode };
  }

  const exhausted = attemptCount >= maxAttempts;
  const nextRetryAt = exhausted
    ? null
    : new Date(now.getTime() + computeMediaRetryDelayMs(attemptCount, { random }));

  const res = await MediaAsset.updateOne(filter, {
    $set: {
      deleteToken: null,
      deleteLeaseExpiresAt: null,
      deleteNextRetryAt: nextRetryAt,
      deleteNeedsManualReview: exhausted,
      deleteLastErrorCode: exhausted ? 'MAX_ATTEMPTS_EXHAUSTED' : classified.errorCode,
      deleteLastErrorMessage: classified.errorMessage,
      deleteLastOutcomeAmbiguous: true,
    },
  });
  if (res.matchedCount === 0) {
    logger.warn(
      {
        publicId: filter.publicId,
        assetId: filter._id?.toString(),
        errorCode: classified.errorCode,
      },
      'Media delete lease lost before persisting ambiguous deletion outcome'
    );
    return { outcome: 'LEASE_LOST' };
  }
  return exhausted
    ? { outcome: 'MANUAL_REVIEW', reason: 'MAX_ATTEMPTS_EXHAUSTED' }
    : { outcome: 'RETRY_SCHEDULED', nextRetryAt, errorCode: classified.errorCode };
}

function buildStuckDeletionEligibility(now, staleAfterMs) {
  const staleCutoff = new Date(now.getTime() - staleAfterMs);
  return {
    status: 'DELETING',
    deleteNeedsManualReview: { $ne: true },
    $and: [
      {
        $or: [{ deleteNextRetryAt: null }, { deleteNextRetryAt: { $lte: now } }],
      },
      {
        $or: [
          { deleteLeaseExpiresAt: { $lte: now } },
          {
            deleteLeaseExpiresAt: null,
            deleteNextRetryAt: { $ne: null, $lte: now },
          },
          {
            deleteLeaseExpiresAt: null,
            deleteNextRetryAt: null,
            updatedAt: { $lte: staleCutoff },
          },
        ],
      },
    ],
  };
}

/**
 * Transitions stale DELETING records that have already exhausted maxAttempts
 * to deleteNeedsManualReview=true without touching unexpired active leases.
 */
export async function flagExhaustedMediaDeletions({
  now = new Date(),
  staleAfterMs = getEnv().MEDIA_RECOVERY_STALE_MS,
  maxAttempts = getEnv().MEDIA_RECOVERY_MAX_ATTEMPTS,
} = {}) {
  const res = await MediaAsset.updateMany(
    {
      ...buildStuckDeletionEligibility(now, staleAfterMs),
      $expr: { $gte: [{ $ifNull: ['$deleteAttemptCount', 0] }, maxAttempts] },
    },
    {
      $set: {
        deleteNeedsManualReview: true,
        deleteToken: null,
        deleteLeaseExpiresAt: null,
        deleteNextRetryAt: null,
        deleteLastErrorCode: 'MAX_ATTEMPTS_EXHAUSTED',
        deleteLastErrorMessage:
          'Media deletion recovery exhausted maximum attempts and requires manual review',
      },
    }
  );
  return res.modifiedCount || 0;
}

/**
 * Atomically claims one eligible stale DELETING media asset with a fresh
 * deleteToken fence and bounded lease duration.
 */
export async function claimNextStuckMediaDeletion({
  now = new Date(),
  staleAfterMs = getEnv().MEDIA_RECOVERY_STALE_MS,
  maxAttempts = getEnv().MEDIA_RECOVERY_MAX_ATTEMPTS,
  assetId = null,
} = {}) {
  const deleteToken = crypto.randomUUID();
  const leaseExpiresAt = new Date(now.getTime() + staleAfterMs);
  const eligibility = {
    ...buildStuckDeletionEligibility(now, staleAfterMs),
    $expr: { $lt: [{ $ifNull: ['$deleteAttemptCount', 0] }, maxAttempts] },
  };
  const filter = assetId ? { _id: assetId, ...eligibility } : eligibility;

  const doc = await MediaAsset.findOneAndUpdate(
    filter,
    {
      $set: {
        deleteToken,
        deleteClaimedAt: now,
        deleteLeaseExpiresAt: leaseExpiresAt,
      },
      $inc: { deleteAttemptCount: 1 },
    },
    {
      returnDocument: 'after',
      sort: { deleteNextRetryAt: 1, deleteLeaseExpiresAt: 1, updatedAt: 1 },
    }
  ).lean();

  return doc ? { doc, deleteToken } : null;
}

/**
 * Recovers one already-claimed stale DELETING asset:
 * - Rechecks all entity references inside a MongoDB transaction while holding deleteToken.
 * - Never calls Cloudinary if referenced.
 * - Never silently restores AVAILABLE when a prior deletion outcome was ambiguous.
 * - Treats Cloudinary `ok` and `not found` idempotently as deleted.
 * - Uses deleteToken fencing on every terminal/retry state update.
 */
export async function processClaimedStuckDeletion(
  doc,
  deleteToken,
  {
    now = new Date(),
    maxAttempts = getEnv().MEDIA_RECOVERY_MAX_ATTEMPTS,
    cloudinaryClient = null,
    random = Math.random,
  } = {}
) {
  let refCheckResult = null;
  const dbSession = await mongoose.startSession();
  try {
    await dbSession.withTransaction(async () => {
      refCheckResult = null;
      const locked = await MediaAsset.findOneAndUpdate(
        { _id: doc._id, status: 'DELETING', deleteToken },
        { $set: { updatedAt: now } },
        { returnDocument: 'after', session: dbSession }
      ).lean();

      if (!locked) {
        refCheckResult = { outcome: 'LEASE_LOST' };
        return;
      }

      const referencedBy = await findAssetReference(locked.publicId, dbSession);
      if (!referencedBy) {
        refCheckResult = { outcome: 'PROCEED_DELETE', asset: locked };
        return;
      }

      // If a previous delete outcome was ambiguous, the remote file may already be gone —
      // never silently restore AVAILABLE or delete from Cloudinary.
      if (locked.deleteLastOutcomeAmbiguous) {
        await MediaAsset.updateOne(
          { _id: locked._id, status: 'DELETING', deleteToken },
          {
            $set: {
              deleteNeedsManualReview: true,
              deleteToken: null,
              deleteLeaseExpiresAt: null,
              deleteNextRetryAt: null,
              deleteLastErrorCode: 'REFERENCED_WITH_AMBIGUOUS_DELETE',
              deleteLastErrorMessage: `Asset is referenced by a ${referencedBy} after an ambiguous deletion attempt`,
            },
          },
          { session: dbSession }
        );
        refCheckResult = { outcome: 'MANUAL_REVIEW', reason: 'referenced_ambiguous', referencedBy };
        return;
      }

      await MediaAsset.updateOne(
        { _id: locked._id, status: 'DELETING', deleteToken },
        {
          $set: {
            status: 'AVAILABLE',
            deleteToken: null,
            deleteClaimedAt: null,
            deleteLeaseExpiresAt: null,
            deleteAttemptCount: 0,
            deleteNextRetryAt: null,
            deleteLastErrorCode: null,
            deleteLastErrorMessage: null,
            deleteLastOutcomeAmbiguous: false,
            deleteNeedsManualReview: false,
          },
        },
        { session: dbSession }
      );
      refCheckResult = { outcome: 'RESTORED_IN_USE', referencedBy };
    });
  } finally {
    await dbSession.endSession();
  }

  if (refCheckResult.outcome !== 'PROCEED_DELETE') {
    return refCheckResult;
  }

  const asset = refCheckResult.asset;
  const cloudinary = cloudinaryClient ?? getCloudinary();
  let result;
  try {
    result = await cloudinary.uploader.destroy(asset.publicId, {
      resource_type: 'image',
      invalidate: true,
    });
  } catch (err) {
    return persistFencedDeleteFailure({
      filter: { _id: asset._id, status: 'DELETING', deleteToken },
      attemptCount: asset.deleteAttemptCount,
      maxAttempts,
      classified: classifyCloudinaryDeleteError(err),
      now,
      random,
    });
  }

  if (result?.result === 'ok' || result?.result === 'not found') {
    const delRes = await MediaAsset.deleteOne({
      _id: asset._id,
      status: 'DELETING',
      deleteToken,
    });
    if (delRes.deletedCount === 0) {
      return { outcome: 'LEASE_LOST' };
    }
    return {
      outcome: result.result === 'not found' ? 'DELETED_NOT_FOUND' : 'DELETED',
      publicId: asset.publicId,
    };
  }

  // Unexpected provider payload — treat as ambiguous, never restore AVAILABLE
  return persistFencedDeleteFailure({
    filter: { _id: asset._id, status: 'DELETING', deleteToken },
    attemptCount: asset.deleteAttemptCount,
    maxAttempts,
    classified: buildUnexpectedProviderResponseClassification(result),
    now,
    random,
  });
}

/**
 * Bounded batch recovery worker for stuck DELETING media assets.
 * Safe for single-designated-scheduler execution and concurrent worker fencing.
 */
export async function recoverStuckMediaDeletions({
  batchSize = 20,
  now = new Date(),
  staleAfterMs = getEnv().MEDIA_RECOVERY_STALE_MS,
  maxAttempts = getEnv().MEDIA_RECOVERY_MAX_ATTEMPTS,
  cloudinaryClient = null,
} = {}) {
  const exhaustedFlagged = await flagExhaustedMediaDeletions({
    now,
    staleAfterMs,
    maxAttempts,
  });

  const summary = {
    exhaustedFlagged,
    scanned: 0,
    deletedCount: 0,
    deletedNotFoundCount: 0,
    restoredInUseCount: 0,
    retryScheduledCount: 0,
    manualReviewCount: 0,
    leaseLostCount: 0,
    finalizeFailedCount: 0,
  };

  for (let i = 0; i < batchSize; i += 1) {
    const claimed = await claimNextStuckMediaDeletion({
      now,
      staleAfterMs,
      maxAttempts,
    });
    if (!claimed) {
      break;
    }
    summary.scanned += 1;

    try {
      const result = await processClaimedStuckDeletion(claimed.doc, claimed.deleteToken, {
        now,
        maxAttempts,
        cloudinaryClient,
      });
      if (result.outcome === 'DELETED') summary.deletedCount += 1;
      else if (result.outcome === 'DELETED_NOT_FOUND') summary.deletedNotFoundCount += 1;
      else if (result.outcome === 'RESTORED_IN_USE') summary.restoredInUseCount += 1;
      else if (result.outcome === 'RETRY_SCHEDULED') summary.retryScheduledCount += 1;
      else if (result.outcome === 'MANUAL_REVIEW') summary.manualReviewCount += 1;
      else if (result.outcome === 'LEASE_LOST') summary.leaseLostCount += 1;
    } catch (err) {
      summary.finalizeFailedCount += 1;
      logger.error(
        {
          assetId: claimed.doc._id.toString(),
          publicId: claimed.doc.publicId,
          err: String(err?.message || 'Media recovery failed').slice(0, 240),
        },
        'Failed to finalize stuck media deletion recovery; record left leased for retry'
      );
    }
  }

  if (summary.exhaustedFlagged > 0 || summary.scanned > 0) {
    logger.info(summary, 'Stuck media deletion recovery batch finished');
  }

  return summary;
}

/**
 * Paginated, environment-scoped admin listing over media_assets.
 * Never exposes internal deletion tokens, credentials, or private config.
 */
export async function listMediaAssets({
  purpose,
  status,
  needsManualReview,
  page = 1,
  limit = 20,
} = {}) {
  const env = getEnv();
  const filter = {
    environment: env.cloudinaryEnvPrefix,
  };
  if (purpose) filter.purpose = purpose;
  if (status) filter.status = status;
  if (typeof needsManualReview === 'boolean') {
    filter.deleteNeedsManualReview = needsManualReview;
  }

  const skip = (page - 1) * limit;
  const [rows, total] = await Promise.all([
    MediaAsset.find(filter)
      .select(
        'publicId url purpose environment format width height bytes status deleteNeedsManualReview deleteAttemptCount deleteLastOutcomeAmbiguous deleteLastErrorCode deleteClaimedAt deleteLeaseExpiresAt deleteNextRetryAt createdAt updatedAt'
      )
      .sort({ createdAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    MediaAsset.countDocuments(filter),
  ]);

  const totalPages = Math.ceil(total / limit) || 1;
  return {
    items: rows.map((row) => ({
      id: row._id.toString(),
      publicId: row.publicId,
      url: row.url,
      purpose: row.purpose,
      environment: row.environment,
      format: row.format,
      width: row.width,
      height: row.height,
      bytes: row.bytes,
      status: row.status,
      deleteNeedsManualReview: Boolean(row.deleteNeedsManualReview),
      deleteAttemptCount: row.deleteAttemptCount || 0,
      deleteLastOutcomeAmbiguous: Boolean(row.deleteLastOutcomeAmbiguous),
      deleteLastErrorCode: row.deleteLastErrorCode || null,
      deleteClaimedAt: row.deleteClaimedAt || null,
      deleteLeaseExpiresAt: row.deleteLeaseExpiresAt || null,
      deleteNextRetryAt: row.deleteNextRetryAt || null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    })),
    pagination: {
      page,
      limit,
      total,
      totalPages,
      hasNext: page < totalPages,
      hasPrev: page > 1,
    },
  };
}
