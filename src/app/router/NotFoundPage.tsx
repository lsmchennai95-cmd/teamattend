import { Link } from 'react-router-dom';
import { StatusScreen } from '@/components/feedback/StatusScreen';

export default function NotFoundPage() {
  return (
    <StatusScreen
      title="Page not found"
      action={
        <Link className="btn primary" to="/">
          Go to my workspace
        </Link>
      }
    >
      The page you are looking for does not exist or has moved.
    </StatusScreen>
  );
}
