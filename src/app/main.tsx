import { createRoot } from 'react-dom/client';
import App from './App';
import '@/styles/global.css';
import '@/styles/forms.css';
import '@/styles/features.css';

const root = document.getElementById('root');
if (!root) throw new Error('Root element #root not found in index.html');

createRoot(root).render(<App />);
