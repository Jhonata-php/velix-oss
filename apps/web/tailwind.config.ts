import type { Config } from 'tailwindcss';

const config: Config = {
  darkMode: 'class',
  content: ['./app/**/*.{ts,tsx}', './components/**/*.{ts,tsx}'],
  theme: {
    extend: {
      // Sobrescreve as paletas "slate" e "indigo" padrão do Tailwind — como o
      // app inteiro já usa classes slate-*/indigo-*, isso aplica a identidade
      // visual (neutros quase-pretos + violeta Velix) em todo canto sem editar
      // cada arquivo. slate-700 é o token de borda (distinto de 800/900, que
      // são superfícies), slate-950 é o fundo geral do app.
      // Neutros puros (sem tom azulado), na linha de painéis como EasyPanel/
      // Vercel: a cor fica pro violeta Velix em detalhes, não no fundo.
      fontFamily: {
        sans: ['var(--font-sans)', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
      colors: {
        slate: {
          50: '#fafafa',
          100: '#f4f4f5',
          200: '#e4e4e7',
          300: '#d4d4d8',
          400: '#a1a1aa',
          500: '#71717a',
          600: '#52525b',
          700: '#27272a',
          800: '#1c1c1f',
          900: '#141416',
          950: '#0c0c0e',
        },
        indigo: {
          50: '#f2f0ff',
          100: '#e4e0ff',
          200: '#c9c2ff',
          300: '#a99cff',
          400: '#8f7cff',
          500: '#7c6cff',
          600: '#6d5dfc',
          700: '#5b4dd6',
          800: '#4a3fb0',
          900: '#3d3494',
        },
      },
    },
  },
  plugins: [],
};

export default config;
