/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{js,jsx}', './client/**/*.{js,jsx,html}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        bg: { DEFAULT: 'rgb(var(--c-bg) / <alpha-value>)', 2: 'rgb(var(--c-bg2) / <alpha-value>)', 3: 'rgb(var(--c-bg3) / <alpha-value>)', 4: 'rgb(var(--c-bg4) / <alpha-value>)' },
        line: 'rgb(var(--c-line) / <alpha-value>)',
        accent: { DEFAULT: 'rgb(var(--c-accent) / <alpha-value>)', hover: 'rgb(var(--c-accent-hover) / <alpha-value>)', soft: 'rgb(var(--c-accent) / 0.15)' },
        // Texte sémantique (espace client) : suit le thème clair/sombre via --t-*
        ink: { DEFAULT: 'rgb(var(--t-base) / <alpha-value>)', strong: 'rgb(var(--t-strong) / <alpha-value>)', soft: 'rgb(var(--t-soft) / <alpha-value>)', muted: 'rgb(var(--t-muted) / <alpha-value>)' },
      },
      fontFamily: { sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'] },
    },
  },
  plugins: [],
};
