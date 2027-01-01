/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#FAF7F4',
        surface: '#FFFFFF',
        subtle: '#F3EEE8',
        border: '#E5DDD3',
        ink: '#1F1819',
        'ink-muted': '#5E5253',
        accent: '#9C4A52',
        'accent-hover': '#823B42',
        'accent-soft': '#F6EAEA',
        success: '#2F6B4F',
        'success-soft': '#EBF4EE',
        warning: '#8A560F',
        'warning-soft': '#FCF3E4',
        danger: '#9E2A2B',
        'danger-soft': '#FBECEC',
      },
      fontFamily: {
        display: ['"Cormorant Garamond"', 'Georgia', '"Times New Roman"', 'serif'],
        sans: ['Inter', 'system-ui', '-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', 'sans-serif'],
      },
      boxShadow: {
        card: '0 1px 2px rgba(31, 24, 25, 0.04), 0 4px 16px rgba(31, 24, 25, 0.04)',
        dialog: '0 12px 48px rgba(31, 24, 25, 0.16)',
      },
      maxWidth: {
        store: '1240px',
      },
    },
  },
  plugins: [],
};
