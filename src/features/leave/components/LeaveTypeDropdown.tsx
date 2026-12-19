import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import type { EmployeeApplyLeaveCode, LeaveDropdownOption } from '../utils/leaveApplyPresentation';

export function LeaveTypeDropdown({
  label = 'Leave type',
  selectedCode,
  options,
  disabled = false,
  onSelect,
}: {
  label?: string;
  selectedCode: EmployeeApplyLeaveCode;
  options: ReadonlyArray<LeaveDropdownOption>;
  disabled?: boolean;
  onSelect: (code: EmployeeApplyLeaveCode) => void;
}) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const labelId = useId();
  const listboxId = useId();

  const selectedOption = options.find((o) => o.code === selectedCode) ?? options[0];
  const isLopSelected = selectedOption?.code === 'unpaid';

  useEffect(() => {
    const idx = options.findIndex((o) => o.code === selectedCode && !o.disabled);
    setHighlightedIndex(idx >= 0 ? idx : options.findIndex((o) => !o.disabled));
  }, [selectedCode, options]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: PointerEvent | MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onWindowKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onWindowKeyDown, true);
    };
  }, [open]);

  const moveHighlight = (delta: 1 | -1) => {
    const enabledIndices = options
      .map((o, idx) => (o.disabled ? -1 : idx))
      .filter((idx) => idx >= 0);
    if (enabledIndices.length === 0) return;
    const currentPos = enabledIndices.indexOf(highlightedIndex);
    const nextPos =
      currentPos === -1
        ? 0
        : (currentPos + delta + enabledIndices.length) % enabledIndices.length;
    setHighlightedIndex(enabledIndices[nextPos]);
  };

  const chooseOption = (opt: LeaveDropdownOption | undefined) => {
    if (!opt || opt.disabled) return;
    onSelect(opt.code);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        moveHighlight(1);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
      } else {
        moveHighlight(-1);
      }
      return;
    }
    if (event.key === 'Enter' || event.key === ' ') {
      if (open) {
        event.preventDefault();
        chooseOption(options[highlightedIndex] ?? selectedOption);
      }
      return;
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    }
  };

  return (
    <div
      ref={rootRef}
      className="ta-lt-dropdown"
      onKeyDown={handleKeyDown}
    >
      <span id={labelId} className="ta-lt-label">
        {label}
      </span>

      <button
        ref={triggerRef}
        type="button"
        className={`ta-lt-trigger${isLopSelected ? ' is-lop' : ''}${open ? ' is-open' : ''}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={labelId}
        aria-controls={open ? listboxId : undefined}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        data-testid="apply-leave-type"
      >
        <span className="ta-lt-trigger-left">
          <span className="ta-lt-trigger-title">{selectedOption?.label ?? 'Casual leave'}</span>
          {selectedOption && (
            <span className={`ta-lt-tag tone-${selectedOption.tagTone}`}>
              {selectedOption.tagText}
            </span>
          )}
        </span>
        <ChevronDown
          size={18}
          className={`ta-lt-chevron${open ? ' is-open' : ''}`}
          aria-hidden="true"
        />
      </button>

      {open && (
        <ul
          id={listboxId}
          role="listbox"
          aria-labelledby={labelId}
          className="ta-lt-menu"
          data-testid="apply-leave-type-listbox"
        >
          {options.map((opt, idx) => {
            const isSelected = opt.code === selectedOption?.code && !opt.disabled;
            const isHighlighted = idx === highlightedIndex && !opt.disabled;
            return (
              <li
                key={opt.code}
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled ? 'true' : undefined}
                tabIndex={-1}
                className={[
                  'ta-lt-option',
                  opt.disabled ? 'is-disabled' : '',
                  isSelected ? 'is-selected' : '',
                  isSelected && opt.code === 'unpaid' ? 'is-lop-selected' : '',
                  isHighlighted ? 'is-highlighted' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => chooseOption(opt)}
                onMouseEnter={() => {
                  if (!opt.disabled) setHighlightedIndex(idx);
                }}
                data-testid={`leave-type-option-${opt.code}`}
              >
                <div className="ta-lt-option-copy">
                  <span className="ta-lt-option-title">{opt.label}</span>
                  {opt.subtitle && <span className="ta-lt-option-sub">{opt.subtitle}</span>}
                </div>
                <div className="ta-lt-option-right">
                  <span className={`ta-lt-tag tone-${opt.tagTone}`}>{opt.tagText}</span>
                  {isSelected && (
                    <Check
                      size={16}
                      strokeWidth={2.5}
                      className={`ta-lt-tick${opt.code === 'unpaid' ? ' is-red' : ''}`}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
