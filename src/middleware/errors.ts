import type { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';

/** An error whose message is safe to show to the user. */
export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, message: string, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function notFound() {
  throw new HttpError(404, 'Not found.', 'not_found');
}

/** Turns every error into a JSON reply. Unexpected ones are logged and never shown. */
export function errorHandler(error: unknown, req: Request, res: Response, next: NextFunction) {
  if (res.headersSent) return next(error);
  if (error instanceof HttpError) {
    res.status(error.status).json({ error: error.message, code: error.code });
    return;
  }
  if (error instanceof ZodError) {
    res.status(400).json({ error: error.issues[0]?.message ?? 'Invalid input.', code: 'invalid_input' });
    return;
  }
  const status = (error as { status?: unknown } | null)?.status;
  if (error instanceof SyntaxError && status === 400) {
    res.status(400).json({ error: 'The request is not valid JSON.', code: 'invalid_input' });
    return;
  }
  if (status === 413) {
    res.status(413).json({ error: 'The file or request is too large. Files can be up to 4 MB.', code: 'too_large' });
    return;
  }
  console.error(`${req.method} ${req.path} failed:`, error);
  res.status(500).json({ error: 'Something went wrong and nothing was confirmed. Please try again.', code: 'server_error' });
}
