import { useState, type InputHTMLAttributes, type ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';

interface AuthFieldProps extends InputHTMLAttributes<HTMLInputElement> {
  label: string;
  icon: ReactNode;
}

export function AuthField({ label, icon, type = 'text', ...input }: AuthFieldProps) {
  const [show, setShow] = useState(false);
  const isPassword = type === 'password';
  return (
    <label>
      {label}
      <div className="input-wrap">
        {icon}
        <input type={isPassword && show ? 'text' : type} {...input} />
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
