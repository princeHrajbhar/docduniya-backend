import type { Request, Response, NextFunction } from 'express';
import { AppError } from '../errors/AppError.js';
import { logger } from '../config/Logger.js';
import { StorageError } from '../modules/file-manager/storage.errors.js';
import { AssetError } from '../modules/asset/asset.error.js';
import { StorageError as AssetStorageError } from '../modules/storage/storage.error.js';

export const globalErrorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
): void => {
  if (res.headersSent) return;

  if (isZodError(err)) {
    const message = err.issues.map((issue) => issue.message).join(', ');
    fail(res, 400, 'VALIDATION_ERROR', message || 'Invalid request');
    return;
  }

  if (isMulterError(err)) {
    const status = err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FILE_COUNT' ? 413 : 400;
    fail(res, status, 'VALIDATION_ERROR', friendlyUploadMessage(err));
    return;
  }

  if (isMongooseDuplicateKeyError(err)) {
    fail(res, 409, 'DUPLICATE_ENTRY', duplicateKeyMessage(err));
    return;
  }

  if (isMongooseValidationError(err)) {
    const messages = Object.values(err.errors).map((error) => error.message).join(', ');
    fail(res, 400, 'VALIDATION_ERROR', messages);
    return;
  }

  if (isMongooseCastError(err)) {
    fail(res, 400, 'BAD_REQUEST', 'Invalid identifier or request value');
    return;
  }

  if (isMalformedJsonError(err)) {
    fail(res, 400, 'VALIDATION_ERROR', 'Malformed JSON body');
    return;
  }

  if (err instanceof AssetError || err instanceof AssetStorageError) {
    // `error` mirrors the legacy envelope used by the asset library and page builder clients.
    if (err.statusCode >= 500) logger.warn({ err, req: sanitiseReq(req) }, 'Asset/page operation failed');
    res.status(err.statusCode).json({
      success: false,
      status: 'error',
      code: err.code,
      message: err.message,
      error: {
        code: err.code,
        message: err.message,
        ...(err.details !== undefined ? { details: err.details } : {}),
      },
    });
    return;
  }

  if (err instanceof StorageError) {
    const invalid = ['INVALID_UPLOAD_FILE', 'INVALID_STORAGE_KEY', 'STORAGE_PROVIDER_NOT_FOUND', 'STORAGE_PROVIDER_NOT_CONFIGURED'].includes(err.code);
    const status = invalid ? 400 : err.code === 'DOWNLOAD_FAILED' ? 404 : 502;
    logger.warn({ err, req: sanitiseReq(req) }, 'File storage operation failed');
    fail(res, status, err.code, err.message);
    return;
  }

  if (isFileNotFoundError(err)) {
    fail(res, 404, 'BAD_REQUEST', 'File not found');
    return;
  }

  if (isCorsError(err)) {
    fail(res, 403, 'FORBIDDEN', err.message);
    return;
  }

  if (err instanceof AppError) {
    if (err.statusCode >= 500) logger.warn({ err, req: sanitiseReq(req) }, 'Operational server error');
    fail(res, err.statusCode, err.code, err.message, err.details);
    return;
  }

  logger.error({ err, req: sanitiseReq(req) }, 'Unhandled error');
  const isDev = process.env.NODE_ENV === 'development';
  res.status(500).json({
    success: false,
    status: 'error',
    code: 'INTERNAL',
    message: 'Internal server error',
    ...(isDev && err instanceof Error && { detail: err.message, stack: err.stack }),
  });
};

function fail(res: Response, statusCode: number, code: string, message: string, details?: unknown): void {
  res.status(statusCode).json({
    success: false,
    status: statusCode < 500 ? 'fail' : 'error',
    code,
    message,
    ...(details !== undefined ? { details } : {}),
  });
}

function isZodError(err: unknown): err is { issues: Array<{ message: string }> } {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'ZodError' && Array.isArray((err as { issues?: unknown }).issues);
}

function isMulterError(err: unknown): err is { name: string; code: string; field?: string; message: string } {
  return typeof err === 'object' && err !== null && ((err as { name?: string }).name === 'MulterError' || ('code' in err && String((err as { code?: unknown }).code).startsWith('LIMIT_')));
}

function friendlyUploadMessage(err: { code: string; field?: string; message: string }): string {
  if (err.code === 'LIMIT_FILE_SIZE') return 'Uploaded file is too large';
  if (err.code === 'LIMIT_FILE_COUNT') return 'Too many files were uploaded';
  if (err.code === 'LIMIT_UNEXPECTED_FILE') return `Unexpected upload field${err.field ? ` "${err.field}"` : ''}`;
  return err.message || 'Invalid file upload';
}

function isMongooseDuplicateKeyError(err: unknown): err is { code: number; keyPattern?: Record<string, unknown> } {
  return typeof err === 'object' && err !== null && (err as { code?: number }).code === 11000;
}
function duplicateKeyMessage(err: { keyPattern?: Record<string, unknown> }): string {
  const field = Object.keys(err.keyPattern || {})[0];
  return field ? `A record with this ${field} already exists` : 'A duplicate record already exists';
}
function isMongooseValidationError(err: unknown): err is { errors: Record<string, { message: string }> } {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'ValidationError' && 'errors' in err;
}
function isMongooseCastError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: string }).name === 'CastError';
}
function isMalformedJsonError(err: unknown): boolean {
  return err instanceof SyntaxError && typeof err === 'object' && err !== null && 'status' in err && (err as { status?: number }).status === 400 && 'body' in err;
}
function isFileNotFoundError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && ['ENOENT', 'EISDIR'].includes(String((err as { code?: unknown }).code));
}
function isCorsError(err: unknown): err is Error {
  return err instanceof Error && err.message === 'Origin is not allowed by CORS';
}
function sanitiseReq(req: Request) {
  return { method: req.method, url: req.originalUrl, ip: req.ip, userAgent: req.get('user-agent') };
}
