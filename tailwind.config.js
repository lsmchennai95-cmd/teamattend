/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: '#10265C',
        navyCard: '#183476',
        primary: '#2454D6',
        primaryDeep: '#1B42B0',
        violet: '#6D4AE0',
        surface: '#F5F7FC',
        ink: '#17243A',
        muted: '#64748B',
        border: '#E5EAF2',
        success: '#15803D',
        warning: '#E9A23B',
        danger: '#DC2626',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
