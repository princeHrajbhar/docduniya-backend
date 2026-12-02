import type { Request, Response, NextFunction } from 'express';
import type { ZodIssue, ZodSchema } from 'zod';
import { AppError, ErrorCode } from '../errors/AppError.js';

/**
 * Express 5 exposes `req.query` through a prototype getter and intentionally
 * provides no setter. Defining an own property safely shadows that getter and
 * makes Zod's coerced/transformed query available to downstream handlers.
 */
const setParsedQuery = (req: Request, parsed: unknown): void => {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

  Object.defineProperty(req, 'query', {
    value: parsed,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};

const issueDepth = (issues: readonly ZodIssue[]): number =>
  issues.reduce((deepest, issue) => Math.max(deepest, issue.path.length), 0);

/**
 * Validates request bodies and writes Zod's parsed/transformed result back to
 * req.body. Wrapped schemas ({ body, query, params }) remain supported.
 */
export const validate = (schema: ZodSchema) => {
  return async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    const directResult = await schema.safeParseAsync(req.body);

    if (directResult.success) {
      req.body = directResult.data;
      next();
      return;
    }

    const wrappedResult = await schema.safeParseAsync({
      body: req.body,
      query: req.query,
      params: req.params,
    });

    if (wrappedResult.success) {
      const parsed = wrappedResult.data as {
        body?: unknown;
        query?: unknown;
        params?: unknown;
      };

      if (parsed.body !== undefined) req.body = parsed.body;
      if (parsed.query !== undefined) setParsedQuery(req, parsed.query);
      if (parsed.params !== undefined) req.params = parsed.params as Request['params'];
      next();
      return;
    }

    // Prefer the parse whose issues point deeper into the submitted payload.
    // This keeps direct-body messages useful while preserving paths such as
    // query.page and params.id for wrapped request schemas.
    const directIssues = directResult.error.issues;
    const wrappedIssues = wrappedResult.error.issues;
    const issues = issueDepth(wrappedIssues) > issueDepth(directIssues)
      ? wrappedIssues
      : directIssues;
    const message = issues.map((issue) => issue.message).join(', ');
    next(new AppError(message || 'Invalid request', 400, ErrorCode.VALIDATION_ERROR));
  };
};
