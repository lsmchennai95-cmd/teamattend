import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { splitHHmmTo12h, to24hHHmm } from '../utils/timeEditValidation';

function useHoldStepper(onStep: () => void) {
  const onStepRef = useRef(onStep);
  const delayRef = useRef<number | null>(null);
  const repeatRef = useRef<number | null>(null);
  const handledByPointerRef = useRef(false);

  useEffect(() => {
    onStepRef.current = onStep;
  }, [onStep]);

  const stop = () => {
    if (delayRef.current !== null) {
      window.clearTimeout(delayRef.current);
      delayRef.current = null;
    }
    if (repeatRef.current !== null) {
      window.clearInterval(repeatRef.current);
      repeatRef.current = null;
    }
  };

  useEffect(() => stop, []);

  return {
    onPointerDown: () => {
      stop();
      handledByPointerRef.current = true;
      onStepRef.current();
      delayRef.current = window.setTimeout(() => {
        repeatRef.current = window.setInterval(() => {
          onStepRef.current();
        }, 85);
      }, 380);
    },
    onPointerUp: stop,
    onPointerLeave: stop,
    onPointerCancel: stop,
    onClick: () => {
      if (handledByPointerRef.current) {
        handledByPointerRef.current = false;
        return;
      }
      onStepRef.current();
    },
  };
}

export function TimeStepperEditor({
  valueHHmm,
  onChangeHHmm,
  error,
}: {
  valueHHmm: string;
  onChangeHHmm: (nextHHmm: string) => void;
  error: string | null;
}) {
  const { hour12, minute, period } = splitHHmmTo12h(valueHHmm);
  const [editingUnit, setEditingUnit] = useState<'hour' | 'minute' | null>(null);
  const [draftValue, setDraftValue] = useState('');

  const stepHour = (delta: 1 | -1) => {
    const nextHour = ((hour12 - 1 + delta + 12) % 12) + 1;
    onChangeHHmm(to24hHHmm(nextHour, minute, period));
  };

  const stepMinute = (delta: 1 | -1) => {
    const nextMin = (minute + delta + 60) % 60;
    onChangeHHmm(to24hHHmm(hour12, nextMin, period));
  };

  const openUnitInput = (unit: 'hour' | 'minute') => {
    setEditingUnit(unit);
    setDraftValue(
      unit === 'hour' ? String(hour12).padStart(2, '0') : String(minute).padStart(2, '0'),
    );
  };

  const commitDraft = () => {
    if (!editingUnit) return;
    const parsed = Number.parseInt(draftValue, 10);
    if (Number.isFinite(parsed)) {
      if (editingUnit === 'hour') {
        const clampedHour = Math.max(1, Math.min(12, parsed));
        onChangeHHmm(to24hHHmm(clampedHour, minute, period));
      } else {
        const clampedMin = Math.max(0, Math.min(59, parsed));
        onChangeHHmm(to24hHHmm(hour12, clampedMin, period));
      }
    }
    setEditingUnit(null);
  };

  const onInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitDraft();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setEditingUnit(null);
    }
  };

  const incHourBind = useHoldStepper(() => stepHour(1));
  const decHourBind = useHoldStepper(() => stepHour(-1));
  const incMinBind = useHoldStepper(() => stepMinute(1));
  const decMinBind = useHoldStepper(() => stepMinute(-1));

  return (
    <div className="m-time-edit-wrap">
      <div className="m-time-edit-row">
        <div className="m-time-col">
          <button
            type="button"
            className="m-time-stepper"
            aria-label="Increase hour"
            {...incHourBind}
          >
            <ChevronUp size={18} aria-hidden="true" />
          </button>

          {editingUnit === 'hour' ? (
            <input
              type="text"
              inputMode="numeric"
              aria-label="Hour"
              className="m-time-box-input"
              maxLength={2}
              autoFocus
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value.replace(/\D/g, '').slice(0, 2))}
              onBlur={commitDraft}
              onKeyDown={onInputKeyDown}
            />
          ) : (
            <button
              type="button"
              className="m-time-box"
              aria-label={`Edit hour, currently ${hour12}`}
              onClick={() => openUnitInput('hour')}
            >
              {String(hour12).padStart(2, '0')}
            </button>
          )}

          <button
            type="button"
            className="m-time-stepper"
            aria-label="Decrease hour"
            {...decHourBind}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        </div>

        <span className="m-time-colon" aria-hidden="true">
          :
        </span>

        <div className="m-time-col">
          <button
            type="button"
            className="m-time-stepper"
            aria-label="Increase minute"
            {...incMinBind}
          >
            <ChevronUp size={18} aria-hidden="true" />
          </button>

          {editingUnit === 'minute' ? (
            <input
              type="text"
              inputMode="numeric"
              aria-label="Minute"
              className="m-time-box-input"
              maxLength={2}
              autoFocus
              value={draftValue}
              onChange={(e) => setDraftValue(e.target.value.replace(/\D/g, '').slice(0, 2))}
              onBlur={commitDraft}
              onKeyDown={onInputKeyDown}
            />
          ) : (
            <button
              type="button"
              className="m-time-box"
              aria-label={`Edit minute, currently ${String(minute).padStart(2, '0')}`}
              onClick={() => openUnitInput('minute')}
            >
              {String(minute).padStart(2, '0')}
            </button>
          )}

          <button
            type="button"
            className="m-time-stepper"
            aria-label="Decrease minute"
            {...decMinBind}
          >
            <ChevronDown size={18} aria-hidden="true" />
          </button>
        </div>

        <div className="m-time-ampm" role="group" aria-label="AM or PM">
          <button
            type="button"
            className={`m-time-ampm-btn${period === 'AM' ? ' is-selected' : ''}`}
            aria-pressed={period === 'AM'}
            onClick={() => onChangeHHmm(to24hHHmm(hour12, minute, 'AM'))}
          >
            AM
          </button>
          <button
            type="button"
            className={`m-time-ampm-btn${period === 'PM' ? ' is-selected' : ''}`}
            aria-pressed={period === 'PM'}
            onClick={() => onChangeHHmm(to24hHHmm(hour12, minute, 'PM'))}
          >
            PM
          </button>
        </div>
      </div>

      <div aria-live="polite">
        {error && (
          <p className="m-time-edit-err" role="alert">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
