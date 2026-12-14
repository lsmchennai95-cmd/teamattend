/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: '#10265B',
        navyCard: '#183476',
        primary: '#3157D5',
        primaryDeep: '#2447BE',
        violet: '#6D4AE0',
        surface: '#F5F7FC',
        ink: '#17233F',
        muted: '#64748B',
        border: '#E5EAF2',
        success: '#16A36A',
        warning: '#E9A23B',
        danger: '#DC4545',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
