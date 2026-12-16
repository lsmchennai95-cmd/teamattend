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

export interface MobilePasswordAssessment {
  filledSegments: 0 | 1 | 2 | 3 | 4;
  label: 'Weak' | 'Fair' | 'Good' | 'Strong';
  rules: {
    minLength: boolean;
    hasNumber: boolean;
    matches: boolean;
  };
  allRulesMet: boolean;
}

/** Evaluates password strength across 4 visual segments plus the required 3-rule mobile checklist. */
export function assessMobilePassword(password: string, confirmPassword: string): MobilePasswordAssessment {
  const minLength = password.length >= 8;
  const hasNumber = /\d/.test(password);
  const matches = password.length > 0 && confirmPassword === password;
  const hasCaseMix = /[a-z]/.test(password) && /[A-Z]/.test(password);
  const hasExtraLengthOrSymbol = password.length >= 12 || /[^a-zA-Z0-9]/.test(password);

  let filledSegments: 0 | 1 | 2 | 3 | 4 = 0;
  if (password.length > 0) {
    if (!minLength) {
      filledSegments = 1;
    } else {
      const score = [minLength, hasNumber, hasCaseMix, hasExtraLengthOrSymbol].filter(Boolean).length;
      filledSegments = score <= 1 ? 1 : score === 2 ? 2 : score === 3 ? 3 : 4;
    }
  }

  const label: MobilePasswordAssessment['label'] =
    filledSegments <= 1 ? 'Weak' : filledSegments === 2 ? 'Fair' : filledSegments === 3 ? 'Good' : 'Strong';

  return {
    filledSegments,
    label,
    rules: { minLength, hasNumber, matches },
    allRulesMet: minLength && hasNumber && matches,
  };
}
