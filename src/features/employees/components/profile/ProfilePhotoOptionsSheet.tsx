import { useRef } from 'react';
import { Camera, ImagePlus, Info, Trash2 } from 'lucide-react';
import { Alert } from '@/components/feedback/Alert';
import { BottomSheet } from '@/components/mobile';
import {
  isProfilePhotoStorageConnected,
  validateProfilePhotoFile,
} from '@/services/profile/profilePhoto.service';

export interface ProfilePhotoOptionsSheetProps {
  open: boolean;
  hasPhoto: boolean;
  error: string | null;
  onClose: () => void;
  onFileSelected: (file: File) => void;
  onValidationError: (message: string) => void;
  onRemoveRequest: () => void;
}

export function ProfilePhotoOptionsSheet({
  open,
  hasPhoto,
  error,
  onClose,
  onFileSelected,
  onValidationError,
  onRemoveRequest,
}: ProfilePhotoOptionsSheetProps) {
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const galleryInputRef = useRef<HTMLInputElement>(null);

  const handlePicked = (file: File | undefined | null) => {
    if (!file) return;
    const result = validateProfilePhotoFile(file);
    if (!result.ok) {
      onValidationError(result.message);
      return;
    }
    onFileSelected(file);
  };

  return (
    <BottomSheet
      open={open}
      title="Profile photo"
      subtitle="Add a clear headshot for your team"
      onClose={onClose}
      footer={
        <button type="button" className="m-pill-btn ta-pf-full-btn" onClick={onClose}>
          Cancel
        </button>
      }
    >
      <div className="ta-pf-photo-options" data-testid="profile-photo-options-sheet">
        {!isProfilePhotoStorageConnected && (
          <div className="ta-pf-storage-notice" role="note" data-testid="profile-photo-storage-notice">
            <Info size={15} aria-hidden="true" />
            <span>Photo saving is coming soon</span>
          </div>
        )}

        <input
          ref={cameraInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          capture="user"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            handlePicked(file);
          }}
        />
        <input
          ref={galleryInputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            handlePicked(file);
          }}
        />

        <div className="ta-pf-photo-action-list">
          <button
            type="button"
            className="ta-pf-photo-option-btn"
            onClick={() => cameraInputRef.current?.click()}
            data-testid="photo-option-camera"
          >
            <span className="ta-pf-photo-opt-ico is-purple" aria-hidden="true">
              <Camera size={18} />
            </span>
            <span>Take a photo</span>
          </button>

          <button
            type="button"
            className="ta-pf-photo-option-btn"
            onClick={() => galleryInputRef.current?.click()}
            data-testid="photo-option-gallery"
          >
            <span className="ta-pf-photo-opt-ico is-blue" aria-hidden="true">
              <ImagePlus size={18} />
            </span>
            <span>Choose from gallery</span>
          </button>

          {hasPhoto && (
            <button
              type="button"
              className="ta-pf-photo-option-btn is-danger"
              onClick={onRemoveRequest}
              data-testid="photo-option-remove"
            >
              <span className="ta-pf-photo-opt-ico is-red" aria-hidden="true">
                <Trash2 size={18} />
              </span>
              <span>Remove photo</span>
            </button>
          )}
        </div>

        {error && <Alert tone="error">{error}</Alert>}

        <p className="ta-pf-photo-note">Up to 5 MB. We resize it for you.</p>
      </div>
    </BottomSheet>
  );
}
