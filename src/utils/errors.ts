import { SupabaseNotConfiguredError } from '@/services/supabase/client';

const FRIENDLY_MESSAGES: Record<string, string> = {
  'permission-denied': 'You do not have permission to access this data.',
  unavailable: 'The service is temporarily unavailable. Try again shortly.',
  '42501': 'You do not have permission to access this data.',
  '23505': 'A matching record already exists.',
  '23503': 'This record references data that could not be found.',
  '42883': 'A server configuration issue occurred while processing your request. Please contact your administrator.',
  '42P01': 'This feature is temporarily unavailable while a database update is pending. Please contact your administrator.',
  '42703': 'A server configuration issue occurred while processing your request. Please contact your administrator.',
  '42804': 'A server configuration issue occurred while processing your request. Please contact your administrator.',
  '0A000': 'This operation is not supported by the current database version. Please contact your administrator.',
  PGRST202: 'This feature is temporarily unavailable while a server update is pending. Please contact your administrator.',
  PGRST301: 'Your session expired. Sign in again.',
  invalid_credentials: 'Incorrect email or password.',
  email_not_confirmed: 'Confirm your email address before signing in.',
  over_request_rate_limit: 'Too many attempts. Wait a moment and try again.',
  user_banned: 'This account has been disabled. Contact your administrator.',
};

const INTERNAL_SQL_ERROR_PATTERNS = [
  /operator does not exist/i,
  /function .+ does not exist/i,
  /relation .+ does not exist/i,
  /column .+ does not exist/i,
];

const OFFLINE_ERROR_PATTERNS = [
  /failed to fetch/i,
  /\bload failed\b/i,
  /networkerror/i,
  /network request failed/i,
  /err_internet_disconnected/i,
];

interface CodedErrorLike {
  code?: string;
  message?: string;
}

/** Centralised conversion of any thrown value to a user-facing message. */
export function toErrorMessage(error: unknown, fallback = 'Something went wrong. Try again.'): string {
  if (error instanceof SupabaseNotConfiguredError) return error.message;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return 'You appear to be offline. An internet connection is required to complete this action.';
  }
  if (error && typeof error === 'object') {
    const coded = error as CodedErrorLike;
    if (coded.code && FRIENDLY_MESSAGES[coded.code]) return FRIENDLY_MESSAGES[coded.code];
    if (coded.message === 'Invalid login credentials') return 'Incorrect email or password.';
    if (coded.message && OFFLINE_ERROR_PATTERNS.some((re) => re.test(coded.message ?? ''))) {
      return 'You appear to be offline. An internet connection is required to complete this action.';
    }
    if (coded.message && INTERNAL_SQL_ERROR_PATTERNS.some((re) => re.test(coded.message ?? ''))) {
      return 'A server configuration issue occurred while processing your request. Please contact your administrator.';
    }
    if (coded.message) return coded.message;
  }
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
