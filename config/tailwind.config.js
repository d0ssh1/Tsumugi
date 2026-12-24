/** @type {import('tailwindcss').Config} */
export default {
  // Пути от этого файла, а не от папки запуска.
  content: { relative: true, files: ['../pages/options.html', '../pages/popup.html', '../src/**/*.{ts,html}'] },
  theme: {
    extend: {
      fontFamily: {
        jp: [
          '"Noto Sans JP"',
          '"Hiragino Kaku Gothic ProN"',
          '"Yu Gothic"',
          'Meiryo',
          '"MS Gothic"',
          'system-ui',
          'sans-serif',
        ],
        ui: ['Inter', 'system-ui', '-apple-system', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['"JetBrains Mono"', '"SF Mono"', 'Consolas', 'monospace'],
      },
      colors: {
        ink: {
          950: '#0b0d12',
          900: '#11141b',
          850: '#161a23',
          800: '#1c2130',
          700: '#2a3040',
          600: '#3a4256',
          400: '#8b93a7',
          300: '#b7bdcc',
          100: '#e8ebf2',
        },
        accent: {
          400: '#8ab4ff',
          500: '#5b8def',
          600: '#3f6fd8',
        },
        jp: '#ffd479',
      },
      keyframes: {
        'jpm-in': {
          '0%': { opacity: '0', transform: 'translateY(-4px) scale(0.98)' },
          '100%': { opacity: '1', transform: 'translateY(0) scale(1)' },
        },
        'jpm-pulse': {
          '0%, 100%': { opacity: '0.35' },
          '50%': { opacity: '1' },
        },
      },
      animation: {
        'jpm-in': 'jpm-in 120ms ease-out',
        'jpm-pulse': 'jpm-pulse 1.1s ease-in-out infinite',
      },
    },
  },
  plugins: [],
};
