import { Link } from 'react-router-dom';
import { ArrowRight, Leaf } from 'lucide-react';
import { Card } from '@/components/ui/Card';

/**
 * The authoritative balance comes from the monthly leave ledger, which needs a trusted writer
 * (see docs/SECURITY.md). Until then no value is shown rather than a fabricated one.
 */
export function LeaveBalanceCard() {
  return (
    <Card
      title="Leave balance"
      subtitle="Your time off at a glance"
      className="balance-card"
      action={
        <div className="round-icon purple">
          <Leaf size={17} />
        </div>
      }
    >
      <div className="balance-total">
        <strong>—</strong>
        <span>days available</span>
      </div>
      <div className="balance-line">
        <span>Leave policy data will appear here once configured.</span>
      </div>
      <Link className="inline-link" to="/employee/leave">
        View leave details <ArrowRight size={14} />
      </Link>
    </Card>
  );
}
