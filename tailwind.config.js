/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        navy: '#0B1F5C',
        navyCard: '#132A72',
        primary: '#2347D5',
        primaryDeep: '#1B3AAE',
        violet: '#6D4AE0',
        surface: '#F4F7FD',
        ink: '#0F1B3D',
        muted: '#5B6784',
      },
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
      },
    },
  },
  plugins: [],
};
