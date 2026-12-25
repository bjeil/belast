/** @type {import('tailwindcss').Config} */

// Farger som CSS-variabler (definert i src/index.css) slik at lyst/mørkt tema
// kan byttes uten å endre komponenter. <alpha-value> lar oss bruke /opacity.
const withAlpha = (v) => `rgb(var(${v}) / <alpha-value>)`;

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        viking: {
          blue: '#132436',
          'blue-light': '#1d3a54',
          'blue-deep': '#0c1826',
          gold: '#DBC067',
          red: '#72121C',
          white: '#FFFFFF'
        },
        app: {
          bg: withAlpha('--app-bg'),
          surface: withAlpha('--app-surface'),
          'surface-deep': withAlpha('--app-surface-deep'),
          'surface-2': withAlpha('--app-surface-2'),
          text: withAlpha('--app-text'),
          border: withAlpha('--app-border'),
          hover: withAlpha('--app-hover'),
          gold: withAlpha('--app-gold'),
          'pain-soft': withAlpha('--app-pain-soft'),
          'pain-light': withAlpha('--app-pain-light'),
          sleep: withAlpha('--app-sleep'),
          nutrition: withAlpha('--app-nutrition')
        },
        load: {
          low: withAlpha('--load-low'),
          mid: withAlpha('--load-mid'),
          high: withAlpha('--load-high')
        },
        rest: withAlpha('--rest'),
        score: {
          cyan: withAlpha('--score-cyan'),
          yellow: withAlpha('--score-yellow'),
          orange: withAlpha('--score-orange'),
          red: withAlpha('--score-red'),
          green: withAlpha('--score-green')
        },
        cal: {
          complete: withAlpha('--cal-complete'),
          incomplete: withAlpha('--cal-incomplete'),
          missing: withAlpha('--cal-missing')
        }
      },
      fontFamily: {
        display: ['"Archivo Black"', 'Arial Black', 'sans-serif'],
        body: ['Montserrat', 'Arial', 'sans-serif']
      }
    }
  },
  plugins: []
}
