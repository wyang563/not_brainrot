/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./src/**/*.{ts,tsx}', './client/**/*.ts'],
  theme: {
    extend: {
      colors: {
        background: '#111214',
        foreground: '#ececef',
        card: '#1a1b1e',
        'card-foreground': '#ececef',
        muted: '#292b2f',
        'muted-foreground': '#aaacb3',
        border: '#36373a',
        primary: '#28bcff',
        'primary-foreground': '#041828',
        accent: '#092638',
        destructive: '#ff9397',
      },
      fontFamily: {
        sans: ['"DM Sans"', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'sans-serif'],
        display: ['"Jersey 10"', 'sans-serif'],
        pixel: ['VT323', 'monospace'],
      },
    },
  },
  corePlugins: { preflight: true },
};
