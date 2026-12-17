import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        // Brand: dark forest green
        forest: { 50: '#eef7f1', 100: '#d5ecdd', 200: '#acd9bd', 300: '#7cc097', 400: '#4ea372', 500: '#2f8757', 600: '#216c45', 700: '#1b5638', 800: '#17452f', 900: '#123826', 950: '#0a2118' },
      },
    },
  },
  plugins: [],
};
export default config;
