import { useEffect } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { EmailOtpType } from '@supabase/supabase-js';
import {
  exchangeAuthCode,
  subscribePasswordRecoverySession,
  verifyAuthOtpToken,
} from '@/services/supabase/auth.service';
import { safeAuthNextPath } from '@/services/supabase/siteUrl';
import { AuthCard } from '../components/AuthCard';
import { mapAuthCallbackError, type AuthErrorReason } from '../utils/authHelpers';

const VALID_OTP_TYPES = new Set<EmailOtpType>(['invite', 'recovery', 'signup', 'email', 'magiclink']);

export default function AuthCallbackPage({ defaultNext = '/login' }: { defaultNext?: string }) {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    const hashParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));

    const errCode = searchParams.get('error_code') ?? hashParams.get('error_code');
    const errParam = searchParams.get('error') ?? hashParams.get('error');
    const errDesc = searchParams.get('error_description') ?? hashParams.get('error_description');
    const typeParam = searchParams.get('type') ?? hashParams.get('type');
    const nextParam = searchParams.get('next');

    const inferredDefault =
      typeParam === 'invite' ? '/auth/set-password' : typeParam === 'recovery' ? '/auth/reset-password' : defaultNext;
    const safeNext = safeAuthNextPath(nextParam, inferredDefault);

    const fail = (reason: AuthErrorReason) => {
      if (!active) return;
      navigate(`/auth/error?reason=${reason}`, { replace: true });
    };

    if (errCode || errParam || errDesc) {
      fail(
        mapAuthCallbackError({
          errorCode: errCode ?? errParam,
          errorDescription: errDesc,
          flowType: typeParam,
          nextPath: safeNext,
        }),
      );
      return () => {
        active = false;
      };
    }

    const code = searchParams.get('code');
    const tokenHash = searchParams.get('token_hash');

    const run = async () => {
      if (code) {
        const { error } = await exchangeAuthCode(code);
        if (!active) return;
        if (error) {
          fail(mapAuthCallbackError({ errorCode: error.code, errorDescription: error.message, flowType: typeParam, nextPath: safeNext }));
          return;
        }
        navigate(safeNext, { replace: true });
        return;
      }

      if (tokenHash && typeParam && VALID_OTP_TYPES.has(typeParam as EmailOtpType)) {
        const { error } = await verifyAuthOtpToken(tokenHash, typeParam as EmailOtpType);
        if (!active) return;
        if (error) {
          fail(mapAuthCallbackError({ errorCode: error.code, errorDescription: error.message, flowType: typeParam, nextPath: safeNext }));
          return;
        }
        const dest =
          typeParam === 'invite'
            ? '/auth/set-password'
            : typeParam === 'recovery'
              ? '/auth/reset-password'
              : safeNext;
        navigate(dest, { replace: true });
        return;
      }

      const hasHashSession = Boolean(hashParams.get('access_token') || hashParams.get('refresh_token'));
      if (!hasHashSession) {
        fail('missing_params');
        return;
      }
    };

    if (code || tokenHash) {
      void run();
      return () => {
        active = false;
      };
    }

    let resolved = false;
    const unsubscribe = subscribePasswordRecoverySession((valid) => {
      if (valid && active && !resolved) {
        resolved = true;
        navigate(safeNext, { replace: true });
      }
    });

    const timer = window.setTimeout(() => {
      if (active && !resolved) {
        const hasHashToken = Boolean(hashParams.get('access_token') || hashParams.get('refresh_token'));
        fail(hasHashToken ? 'session_missing' : 'missing_params');
      }
    }, 1800);

    return () => {
      active = false;
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [searchParams, navigate, defaultNext]);

  return (
    <AuthCard title="Verifying link" subtitle="Checking your TeamAttend authentication link…" footer={null}>
      <div className="loading-inline" role="status" aria-live="polite">
        <div className="spinner" aria-hidden="true" />
        <span>Validating your secure token…</span>
      </div>
    </AuthCard>
  );
}
