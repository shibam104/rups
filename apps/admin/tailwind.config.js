/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#F6F5F3',
        surface: '#FFFFFF',
        subtle: '#EFECE8',
        border: '#E2DDD6',
        sidebar: '#1B191A',
        'sidebar-hover': '#2A2628',
        'sidebar-border': '#2F2A2C',
        ink: '#1F1819',
        'ink-muted': '#5E5455',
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
        card: '0 1px 2px rgba(27, 25, 26, 0.04), 0 4px 14px rgba(27, 25, 26, 0.04)',
      },
    },
  },
  plugins: [],
};
