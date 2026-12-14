export type ErrorCode =
  | 'INVALID_USERNAME'
  | 'USERNAME_TAKEN'
  | 'USER_NOT_FOUND'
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
