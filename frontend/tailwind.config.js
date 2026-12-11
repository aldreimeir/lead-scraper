/** @type {import('tailwindcss').Config} */
// Colours point at the instrument-panel tokens in src/instrument.css, so utilities follow the DARK / LITE switch.
// (Opacity modifiers such as bg-signal/20 don't work with these; use the component classes instead.)
export default {
  content: ['./index.html', './src/**/*.{js,jsx}'],
  theme: {
    extend: {
      colors: {
        panel: {
          900: 'var(--panel-900)', 800: 'var(--panel-800)', 700: 'var(--panel-700)', 600: 'var(--panel-600)', 500: 'var(--panel-500)',
        },
        cream: { 100: 'var(--cream-100)', 300: 'var(--cream-300)', 500: 'var(--cream-500)' },
        faint: 'var(--faint)',
        signal: { DEFAULT: 'var(--signal)', dim: 'var(--signal-dim)', glow: 'var(--signal-glow)' },
        done: 'var(--done)',
        danger: 'var(--red)',
        caution: 'var(--yellow)',
        info: 'var(--blue)',
        edge: { light: 'var(--edge-light)', dark: 'var(--edge-dark)' },
      },
      borderColor: { DEFAULT: 'var(--edge-dark)' },
      fontFamily: {
        sans: ['var(--font)'],
        mono: ['var(--mono)'],
      },
    },
  },
  plugins: [],
};
