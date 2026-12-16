import { useId, useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface AuthFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  icon: ReactNode;
  variant?: 'default' | 'mobile';
}

export function AuthField({
  label,
  icon,
  type = 'text',
  variant = 'default',
  id: providedId,
  ...input
}: AuthFieldProps) {
  const [show, setShow] = useState(false);
  const autoId = useId();
  const fieldId = providedId ?? autoId;
  const isPassword = type === 'password';

  if (variant === 'mobile') {
    return (
      <div className="m-auth-field">
        <label htmlFor={fieldId} className="m-auth-field-label">
          {label}
        </label>
        <div className="m-auth-input-wrap">
          <span className="m-auth-input-ico" aria-hidden="true">
            {icon}
          </span>
          <input
            id={fieldId}
            className={`m-auth-input${isPassword ? ' has-toggle' : ''}`}
            type={isPassword && show ? 'text' : type}
            {...input}
          />
          {isPassword && (
            <button
              type="button"
              className="m-auth-eye-btn"
              onClick={() => setShow((prev) => !prev)}
              aria-label={show ? 'Hide password' : 'Show password'}
            >
              {show ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <label htmlFor={fieldId}>
      {label}
      <div className="input-wrap">
        {icon}
        <input id={fieldId} type={isPassword && show ? 'text' : type} {...input} />
        {isPassword && (
          <button
            type="button"
            className="input-action"
            onClick={() => setShow(!show)}
            aria-label={show ? 'Hide password' : 'Show password'}
          >
            {show ? <EyeOff size={16} /> : <Eye size={16} />}
          </button>
        )}
      </div>
    </label>
  );
}
