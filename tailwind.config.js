/** @type {import('tailwindcss').Config} */
export default {
  content: [
    './public/**/*.{html,js}',
    './src/**/*.{html,js,css}',
    './*.{html,js}'
  ],
  darkMode: 'class',
  theme: {
    extend: {
      fontFamily: {
        sans: ['"Plus Jakarta Sans"', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'monospace'],
      },
      colors: {
        primarySage: '#A2B997',
        primarySageHover: '#92A987',
        accentPink: '#FF70A6',
        accentBlush: '#FFB7C5',
      },
      boxShadow: {
        'neon-sage': '0 0 25px rgba(162, 185, 151, 0.45)',
      },
    },
  },
  plugins: [],
};
