/** @type {import('tailwindcss').Config} */
export default {
  content: {
    files: [
      './public/**/*.{html,js}',
      './public/order/*.{html,js}',
      './public/landing/*.{html,js}',
      './src/**/*.{html,js,css}',
      './*.{html,js}'
    ],
    // The generated inline styles are output, not a source of utility classes.
    transform: {
      html: html => html.replace(/<!-- critical-css:start -->[\s\S]*?<!-- critical-css:end -->/g, ''),
    },
  },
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
