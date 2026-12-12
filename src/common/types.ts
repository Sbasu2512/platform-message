export interface FunctionReturns {
  error?: string;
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
