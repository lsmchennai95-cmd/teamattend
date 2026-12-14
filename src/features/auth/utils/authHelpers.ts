export type AuthErrorReason =
  | 'invite_expired'
  | 'recovery_expired'
  | 'otp_expired'
  | 'access_denied'
  | 'invalid_token'
  | 'token_already_used'
  | 'session_missing'
  | 'invalid_credentials'
  | 'missing_params';

export function mapAuthCallbackError(opts: {
  errorCode?: string | null;
  errorDescription?: string | null;
  flowType?: string | null;
  nextPath?: string | null;
}): AuthErrorReason {
  const code = (opts.errorCode ?? '').toLowerCase();
  const desc = (opts.errorDescription ?? '').toLowerCase();
  const isInvite = opts.flowType === 'invite' || opts.nextPath === '/auth/set-password';
  const isRecovery = opts.flowType === 'recovery' || opts.nextPath === '/auth/reset-password';

  if (desc.includes('already been used') || desc.includes('already used')) {
    return isInvite ? 'invite_expired' : isRecovery ? 'recovery_expired' : 'token_already_used';
  }
  if (code === 'otp_expired' || desc.includes('expired')) {
    return isInvite ? 'invite_expired' : isRecovery ? 'recovery_expired' : 'otp_expired';
  }
  if (code === 'access_denied') {
    return isInvite ? 'invite_expired' : 'access_denied';
  }
  if (desc.includes('invalid') || code === 'validation_failed') {
    return 'invalid_token';
  }
  return isInvite ? 'invite_expired' : isRecovery ? 'recovery_expired' : 'invalid_token';
}

export function evaluatePasswordStrength(password: string): {
  score: number;
  label: 'Too short' | 'Weak' | 'Fair' | 'Good' | 'Strong';
  tone: 'danger' | 'orange' | 'blue' | 'green';
  checks: { length: boolean; caseMix: boolean; digitOrSymbol: boolean };
} {
  const length = password.length >= 8;
  const caseMix = /[a-z]/.test(password) && /[A-Z]/.test(password);
  const digitOrSymbol = /[\d!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(password);

  if (!length) {
    return { score: password ? 15 : 0, label: 'Too short', tone: 'danger', checks: { length, caseMix, digitOrSymbol } };
  }
  const passed = [length, caseMix, digitOrSymbol, password.length >= 12].filter(Boolean).length;
  if (passed <= 1) return { score: 35, label: 'Weak', tone: 'danger', checks: { length, caseMix, digitOrSymbol } };
  if (passed === 2) return { score: 60, label: 'Fair', tone: 'orange', checks: { length, caseMix, digitOrSymbol } };
  if (passed === 3) return { score: 82, label: 'Good', tone: 'blue', checks: { length, caseMix, digitOrSymbol } };
  return { score: 100, label: 'Strong', tone: 'green', checks: { length, caseMix, digitOrSymbol } };
}
