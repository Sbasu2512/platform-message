export type ErrorCode =
  | 'INVALID_USERNAME'
  | 'USERNAME_TAKEN'
  | 'USER_NOT_FOUND'
  | 'INVALID_BUNDLE'
  | 'INVALID_REGISTRATION_TOKEN'
  | 'PHONE_ALREADY_REGISTERED'
  | 'PHONE_REQUIRED'
  | 'DEVICE_ALREADY_REGISTERED'
  | 'DEVICE_NOT_FOUND'
  | 'DEVICE_LIMIT_REACHED'
  | 'INVALID_LINK_PROOF'
  | 'INVALID_SIGNATURE'
  | 'VERIFICATION_NOT_CONFIGURED'
  | 'ALREADY_VERIFIED'
  | 'VERIFICATION_FAILED'
  | 'UNAUTHORIZED_WEBHOOK'
  | 'INTERNAL_SERVER_ERROR';

export interface FunctionReturns {
  error?: string;
  /** Machine-readable reason; the controller maps it to an HTTP status. */
  code?: ErrorCode;
  success: boolean;
  data?: any;
}

export interface APIResponse extends FunctionReturns {
  status_code: number;
  service: string;
  timestamp: string;
}

export interface SuggestionOptions {
  count?: number;
  minLength?: number;
  maxLength?: number;
}
