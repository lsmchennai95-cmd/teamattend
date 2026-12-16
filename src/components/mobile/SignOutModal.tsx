import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { signOut } from '@/services/supabase/auth.service';
import { toErrorMessage } from '@/utils/errors';
import { ConfirmModal } from './ConfirmModal';

export function SignOutModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const lockRef = useRef(false);

  const handleClose = () => {
    if (busy) return;
    setErrorMsg(null);
    onClose();
  };

  const handleConfirm = async () => {
    if (lockRef.current || busy) return;
    lockRef.current = true;
    setBusy(true);
    setErrorMsg(null);
    try {
      await signOut();
      onClose();
      navigate('/auth/login', { replace: true });
    } catch (err) {
      setErrorMsg(toErrorMessage(err, 'Could not sign out. Please try again.'));
    } finally {
      lockRef.current = false;
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      open={open}
      onClose={handleClose}
      onConfirm={handleConfirm}
      title="Sign out of TeamAttend?"
      body="You will need to sign in again to check in, track attendance or manage leave."
      confirmLabel="Sign out"
      confirmTone="danger"
      icon={<LogOut size={28} strokeWidth={2} />}
      iconTileBg="#FDE8E8"
      iconColor="#B91C1C"
      busy={busy}
      error={errorMsg}
    >
      <p className="m-confirm-note">
        Signing out does not check you out. Your attendance for today is not affected.
      </p>
    </ConfirmModal>
  );
}
