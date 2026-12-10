/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        ink: { DEFAULT: '#151413', soft: '#3b3834', muted: '#7b746b', faint: '#a59e94' },
        paper: { DEFAULT: '#f6f3ee', deep: '#eee9e1' },
        line: { DEFAULT: '#e4ddd2', strong: '#d3cabd' },
        night: { DEFAULT: '#121110', soft: '#1c1a18', line: '#2b2825', text: '#d8d1c6', muted: '#8f877c' },
        gold: { DEFAULT: '#9b7c4e', dark: '#7a5f39', soft: '#f2eadc', line: '#e2d3b8' },
        good: { DEFAULT: '#3d7350', soft: '#e7f1ea' },
        warn: { DEFAULT: '#a26a17', soft: '#f8eedd' },
        bad: { DEFAULT: '#a6423a', soft: '#f6e4e1' },
        info: { DEFAULT: '#3e5d86', soft: '#e5ecf5' },
      },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"Segoe UI"', '"Helvetica Neue"', 'Arial', 'sans-serif'],
        serif: ['"Iowan Old Style"', '"Palatino Linotype"', 'Palatino', '"Book Antiqua"', 'Georgia', 'serif'],
        mono: ['ui-monospace', 'SFMono-Regular', 'Menlo', 'Consolas', 'monospace'],
      },
      letterSpacing: { brand: '0.32em' },
      boxShadow: {
        card: '0 1px 2px rgba(21, 20, 19, 0.04), 0 1px 1px rgba(21, 20, 19, 0.03)',
        pop: '0 18px 50px -12px rgba(21, 20, 19, 0.35)',
      },
    },
  },
  plugins: [],
};
