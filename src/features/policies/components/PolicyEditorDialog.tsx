import { useState } from 'react';
import { Alert } from '@/components/feedback/Alert';
import { Dialog } from '@/components/ui/Dialog';
import { useToast } from '@/contexts/toastContext';
import { useOfficeConfig } from '@/features/settings/officeConfigContext';
import {
  defaultEffectiveFrom,
  diffVersions,
  earliestEffectiveFrom,
  validateEffectiveFrom,
  validateVersionInput,
  type Policy,
  type PolicyVersionInput,
} from '@/lib/policies';
import { monthOfKey } from '@/lib/time';
import { formatDate, officeToday } from '@/utils/date';
import { toErrorMessage } from '@/utils/errors';
import { addPolicyVersion, createPolicy } from '@/services/supabase/leave-policy.service';

type Mode = { kind: 'create' } | { kind: 'version'; policy: Policy };

const blank = (effectiveFrom: string): PolicyVersionInput => ({
  monthlyLeaveCredit: 1,
  allowedLateCount: 2,
  lateDeduction: 0.5,
  carryForwardEnabled: true,
  maximumCarryForward: null,
  excludeHolidaysFromLeave: true,
  effectiveFrom,
});

/**
 * Create a policy, or save a new immutable version of one. A confirmation step lists exactly what changes,
 * from when, and what does not (closed months), before anything is written (brief §5, §8.4).
 */
export function PolicyEditorDialog({ mode, actorUid, onClose, onSaved }: {
  mode: Mode;
  actorUid: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { config } = useOfficeConfig();
  const { notify } = useToast();
  const today = officeToday();
  const latest = mode.kind === 'version' ? mode.policy.versions[mode.policy.versions.length - 1] : null;
  const earliest = earliestEffectiveFrom(config.lastClosedMonth, today);
  const suggested = defaultEffectiveFrom(today) < earliest ? earliest : defaultEffectiveFrom(today);
  const [name, setName] = useState('');
  const [employmentType, setEmploymentType] = useState<'Trainee' | 'Permanent'>('Trainee');
  const [v, setV] = useState<PolicyVersionInput>(
    latest ? { ...latest, effectiveFrom: suggested } : blank(suggested),
  );
  const [capOn, setCapOn] = useState(latest?.maximumCarryForward != null);
  const [step, setStep] = useState<'edit' | 'confirm'>('edit');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = <K extends keyof PolicyVersionInput>(k: K, value: PolicyVersionInput[K]) =>
    setV((s) => ({ ...s, [k]: value }));
  const input: PolicyVersionInput = { ...v, maximumCarryForward: v.carryForwardEnabled && capOn ? v.maximumCarryForward ?? 0 : null };
  const changes = latest ? diffVersions(latest, input) : [];

  const review = () => {
    const problems = [...validateVersionInput(input)];
    const dateError = validateEffectiveFrom(input.effectiveFrom, config.lastClosedMonth, today);
    if (dateError) problems.push(dateError);
    if (mode.kind === 'create' && !name.trim()) problems.push('Name the policy.');
    if (mode.kind === 'version' && !changes.length) problems.push('Nothing has changed.');
    setError(problems.length ? problems.join(' ') : null);
    if (!problems.length) setStep('confirm');
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const ctx = { actorUid, lastClosedMonth: config.lastClosedMonth, today };
      if (mode.kind === 'create') {
        await createPolicy({ name, employmentType, version: input }, ctx);
        notify(`Policy “${name.trim()}” created.`);
      } else {
        const id = await addPolicyVersion(mode.policy, input, ctx);
        notify(`${mode.policy.name}: version ${id} saved, effective ${formatDate(input.effectiveFrom, 'MMM D, YYYY')}.`);
      }
      onSaved();
      onClose();
    } catch (e) {
      setError(toErrorMessage(e, 'Could not save the policy.'));
      setStep('edit');
    } finally {
      setBusy(false);
    }
  };

  const fromMonth = monthOfKey(input.effectiveFrom);
  return (
    <Dialog
      open
      wide
      title={mode.kind === 'create' ? 'New leave policy' : `Edit ${mode.policy.name}`}
      description={
        mode.kind === 'create'
          ? 'Version v1 of a new policy.'
          : `Saving creates a new version. The current versions stay in the history and are never changed.`
      }
      onClose={onClose}
      footer={
        step === 'edit' ? (
          <>
            <button className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button className="btn primary" onClick={review}>
              Review changes
            </button>
          </>
        ) : (
          <>
            <button className="btn ghost" onClick={() => setStep('edit')}>
              Back
            </button>
            <button className="btn primary" disabled={busy} onClick={() => void save()}>
              {busy ? 'Saving…' : 'Confirm and save'}
            </button>
          </>
        )
      }
    >
      {step === 'edit' ? (
        <div className="leave-form">
          {mode.kind === 'create' && (
            <div className="form-two">
              <label>
                Policy name
                <input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                Employment type
                <select
                  value={employmentType}
                  onChange={(e) => setEmploymentType(e.target.value as 'Trainee' | 'Permanent')}
                >
                  <option>Trainee</option>
                  <option>Permanent</option>
                </select>
              </label>
            </div>
          )}
          <div className="form-two">
            <label>
              Monthly entitlement (days)
              <input
                type="number"
                min={0}
                max={31}
                step={0.5}
                value={v.monthlyLeaveCredit}
                onChange={(e) => set('monthlyLeaveCredit', Number(e.target.value))}
              />
            </label>
            <label>
              Free lates per month
              <input
                type="number"
                min={0}
                max={31}
                step={1}
                value={v.allowedLateCount}
                onChange={(e) => set('allowedLateCount', Number(e.target.value))}
              />
            </label>
          </div>
          <div className="form-two">
            <label>
              Deduction per extra late (days)
              <input
                type="number"
                min={0}
                max={5}
                step={0.5}
                value={v.lateDeduction}
                onChange={(e) => set('lateDeduction', Number(e.target.value))}
              />
            </label>
            <label>
              Effective from (first of a month, earliest {formatDate(earliest, 'MMM D, YYYY')})
              <input
                type="month"
                min={monthOfKey(earliest)}
                value={monthOfKey(v.effectiveFrom)}
                onChange={(e) => set('effectiveFrom', `${e.target.value}-01`)}
              />
            </label>
          </div>
          <label className="check-row">
            <input
              type="checkbox"
              checked={v.carryForwardEnabled}
              onChange={(e) => set('carryForwardEnabled', e.target.checked)}
            />
            Carry unused leave forward to the next month
          </label>
          {v.carryForwardEnabled && (
            <div className="form-two">
              <label className="check-row">
                <input type="checkbox" checked={capOn} onChange={(e) => setCapOn(e.target.checked)} />
                Cap the carried-forward balance
              </label>
              {capOn && (
                <label>
                  Maximum carried forward (days)
                  <input
                    type="number"
                    min={0}
                    step={0.5}
                    value={v.maximumCarryForward ?? 0}
                    onChange={(e) => set('maximumCarryForward', Number(e.target.value))}
                  />
                </label>
              )}
            </div>
          )}
          <label className="check-row">
            <input
              type="checkbox"
              checked={v.excludeHolidaysFromLeave}
              onChange={(e) => set('excludeHolidaysFromLeave', e.target.checked)}
            />
            Do not count configured holidays as leave days
          </label>
          {error && <Alert tone="error">{error}</Alert>}
        </div>
      ) : (
        <div>
          <p className="leave-footnote">
            <b>From {formatDate(input.effectiveFrom, 'MMMM D, YYYY')}</b>
            {mode.kind === 'version' ? ` (new version, replacing ${latest?.id} from that date):` : ':'}
          </p>
          <ul className="change-list">
            {mode.kind === 'version'
              ? changes.map((c) => (
                  <li key={c.label}>
                    <b>{c.label}:</b> <s>{c.before}</s> → {c.after}
                  </li>
                ))
              : Object.entries({
                  Name: name.trim(),
                  'Employment type': employmentType,
                  'Monthly entitlement': `${input.monthlyLeaveCredit} day(s)`,
                  'Free lates per month': String(input.allowedLateCount),
                  'Deduction per extra late': `${input.lateDeduction} day(s)`,
                  'Carry-forward': !input.carryForwardEnabled
                    ? 'None'
                    : input.maximumCarryForward === null
                      ? 'Unlimited'
                      : `Up to ${input.maximumCarryForward} day(s)`,
                  'Holidays excluded from leave': input.excludeHolidaysFromLeave ? 'Yes' : 'No',
                }).map(([k, val]) => (
                  <li key={k}>
                    <b>{k}:</b> {val}
                  </li>
                ))}
          </ul>
          <div className="confirm-note">
            <b>What does not change:</b> closed months are not affected
            {config.lastClosedMonth ? ` (everything up to ${config.lastClosedMonth} stays as closed)` : ''}.
            {mode.kind === 'version' ? ` Months before ${fromMonth} keep the versions they use today.` : ''}{' '}
            Balances already in the ledger are never recalculated; fix a closed month with a balance adjustment.
          </div>
          {error && <Alert tone="error">{error}</Alert>}
        </div>
      )}
    </Dialog>
  );
}
