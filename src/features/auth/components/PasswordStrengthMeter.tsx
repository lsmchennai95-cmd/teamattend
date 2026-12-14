import { Check, Circle } from 'lucide-react';
import { evaluatePasswordStrength } from '../utils/authHelpers';

export function PasswordStrengthMeter({ password }: { password: string }) {
  const result = evaluatePasswordStrength(password);
  const rows = [
    { ok: result.checks.length, text: 'At least 8 characters' },
    { ok: result.checks.caseMix, text: 'Upper and lowercase letters' },
    { ok: result.checks.digitOrSymbol, text: 'Number or special symbol' },
  ];

  return (
    <div className="pw-strength" aria-live="polite">
      <div className="pw-strength-head">
        <span>Password strength</span>
        <strong className={`pw-label ${result.tone}`}>{password ? result.label : 'Enter password'}</strong>
      </div>
      <div className="pw-bar" role="progressbar" aria-valuenow={result.score} aria-valuemin={0} aria-valuemax={100}>
        <span className={`pw-fill ${result.tone}`} style={{ width: `${result.score}%` }} />
      </div>
      <ul className="pw-checks">
        {rows.map((r) => (
          <li key={r.text} className={r.ok ? 'ok' : ''}>
            {r.ok ? <Check size={12} aria-hidden="true" /> : <Circle size={12} aria-hidden="true" />}
            <span>{r.text}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
