import type { Response } from 'express';
import type { APIResponse, ErrorCode, FunctionReturns } from './types.js';

export const ERROR_STATUS: Record<ErrorCode, number> = {
  INVALID_USERNAME: 400,
  INVALID_BUNDLE: 400,
  INVALID_REGISTRATION_TOKEN: 403,
  INVALID_LINK_PROOF: 403,
  INVALID_SIGNATURE: 403,
  USER_NOT_FOUND: 404,
  DEVICE_NOT_FOUND: 404,
  USERNAME_TAKEN: 409,
  PHONE_ALREADY_REGISTERED: 409,
  DEVICE_ALREADY_REGISTERED: 409,
  PHONE_REQUIRED: 409,
  DEVICE_LIMIT_REACHED: 409,
  ALREADY_VERIFIED: 409,
  VERIFICATION_FAILED: 400,
  UNAUTHORIZED_WEBHOOK: 401,
  VERIFICATION_NOT_CONFIGURED: 503,
  UNKNOWN_DEVICE: 409,
  QUEUE_FULL: 429,
  TOO_LARGE: 413,
  TOO_MANY_TARGETS: 400,
  MEDIA_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  BAD_FRAME: 400,
  CALLS_DISABLED: 404,
  STALE_REQUEST: 401,
  REPLAYED_REQUEST: 401,
  NOT_AUTHENTICATED: 401,
  MEDIA_HASH_MISMATCH: 400,
  UNSUPPORTED_CONTENT_TYPE: 415,
  INTERNAL_SERVER_ERROR: 500,
};

/** Wraps a service result in the common envelope and sets the real HTTP status, not only the body field. */
export function reply(
  res: Response,
  service: string,
  result: FunctionReturns,
  okStatus = 200,
): APIResponse {
  const status = result.success ? okStatus : ERROR_STATUS[result.code ?? 'INTERNAL_SERVER_ERROR'];
  res.status(status);
  return { ...result, status_code: status, service, timestamp: new Date().toISOString() };
}

export const failureOf = (code: ErrorCode, message: string, data?: unknown): FunctionReturns => ({
  success: false,
  code,
  error: message,
  ...(data === undefined ? {} : { data }),
});
