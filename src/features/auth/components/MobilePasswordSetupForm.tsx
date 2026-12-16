import type { FormEvent } from 'react';
import { Check, LockKeyhole } from 'lucide-react';
import { AuthField } from './AuthField';
import { assessMobilePassword } from '../utils/authHelpers';

interface MobilePasswordSetupFormProps {
  newPassword: string;
  confirmPassword: string;
  onChangeNewPassword: (value: string) => void;
  onChangeConfirmPassword: (value: string) => void;
  onSubmit: (e: FormEvent) => void;
  error?: string;
  success?: string;
  busy: boolean;
}

export function MobilePasswordSetupForm({
  newPassword,
  confirmPassword,
  onChangeNewPassword,
  onChangeConfirmPassword,
  onSubmit,
  error,
  success,
  busy,
}: MobilePasswordSetupFormProps) {
  const assessment = assessMobilePassword(newPassword, confirmPassword);
  const segments = [0, 1, 2, 3];
  const ruleItems = [
    { ok: assessment.rules.minLength, text: 'At least 8 characters' },
    { ok: assessment.rules.hasNumber, text: 'Contains a number' },
    { ok: assessment.rules.matches, text: 'Both passwords match' },
  ];

  return (
    <form className="m-auth-form" onSubmit={onSubmit} noValidate>
      <AuthField
        variant="mobile"
        label="New password"
        icon={<LockKeyhole size={19} />}
        type="password"
        value={newPassword}
        onChange={(e) => onChangeNewPassword(e.target.value)}
        required
        minLength={8}
        autoFocus
        placeholder="At least 8 characters"
        autoComplete="new-password"
      />

      <div className="m-pw-meter">
        <div className="m-pw-meter-head">
          <span>Password strength</span>
          <strong className={`m-pw-meter-lbl${assessment.filledSegments === 1 ? ' is-weak' : assessment.filledSegments > 1 ? ' is-good' : ''}`}>
            {newPassword ? assessment.label : '—'}
          </strong>
        </div>
        <div
          className="m-pw-segments"
          role="img"
          aria-label={newPassword ? `Password strength: ${assessment.label}` : 'Password strength meter'}
        >
          {segments.map((idx) => {
            const isFilled = idx < assessment.filledSegments;
            const toneClass = !isFilled
              ? ''
              : assessment.filledSegments === 1
                ? 'is-amber'
                : 'is-green';
            return <span key={idx} className={`m-pw-seg ${toneClass}`.trim()} />;
          })}
        </div>
      </div>

      <AuthField
        variant="mobile"
        label="Confirm password"
        icon={<LockKeyhole size={19} />}
        type="password"
        value={confirmPassword}
        onChange={(e) => onChangeConfirmPassword(e.target.value)}
        required
        minLength={8}
        placeholder="Re-enter your password"
        autoComplete="new-password"
      />

      <ul className="m-pw-rules" aria-label="Password requirements">
        {ruleItems.map((rule) => (
          <li key={rule.text} className={rule.ok ? 'is-met' : ''}>
            <span className="m-pw-marker" aria-hidden="true">
              {rule.ok && <Check size={12} strokeWidth={3} />}
            </span>
            <span>{rule.text}</span>
          </li>
        ))}
      </ul>

      <div aria-live="polite">
        {error && (
          <div className="m-auth-error" role="alert">
            {error}
          </div>
        )}
        {success && (
          <div className="m-auth-success" role="status">
            {success}
          </div>
        )}
      </div>

      <button
        type="submit"
        className="m-auth-submit"
        disabled={!assessment.allRulesMet || busy || Boolean(success)}
      >
        {busy && <span className="m-auth-spinner" aria-hidden="true" />}
        <span>{busy ? 'Saving password…' : 'Set password and continue'}</span>
      </button>
    </form>
  );
}
