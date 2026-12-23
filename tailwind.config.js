// Tailwind settings for the site stylesheet. `npm run build:css` writes
// assets/site.css from the classes used in the files listed in "content".
// The Dockerfile runs it on every deploy, so the live site is always current.
module.exports = {
  content: ['./views/**/*.ejs', './server.js', './blog-posts.json', './faq.json', './careers.json', './services.json', './service-pages.json', './content/**/*.md'],
  theme: {
    extend: {
      fontFamily: {
        heading: ['Jost', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        body: ['"EB Garamond"', 'Georgia', 'serif'],
        bebas: ['"Bebas Neue"', 'sans-serif'],
      },
      colors: {
        gold: { DEFAULT: '#C8973F', light: '#DFC48A', dark: '#A87A2E' },
        navy: { DEFAULT: '#0E2240', deep: '#081527' },
        ivory: '#F7F3EA',
        hairline: '#D9C48F',
        ink: '#1C2B3A',
      },
      boxShadow: {
        gold: '0 12px 40px -12px rgba(201,162,75,0.45)',
        elegant: '0 20px 50px -20px rgba(11,20,34,0.25)',
      },
      backgroundImage: {
        'gold-gradient': 'linear-gradient(135deg,#B8862F 0%,#C9A24B 35%,#E8D58A 65%,#B8862F 100%)',
        'navy-gradient': 'linear-gradient(180deg,#1B2A45 0%,#0E1A2D 100%)',
        'cream-gradient': 'linear-gradient(135deg,#FAF6ED 0%,#EFE5CE 100%)',
      },
      animation: {
        marquee: 'marquee 35s linear infinite',
        float: 'float 6s ease-in-out infinite',
      },
      keyframes: {
        marquee: { from: { transform: 'translateX(0)' }, to: { transform: 'translateX(-50%)' } },
        float: { '0%,100%': { transform: 'translateY(0)' }, '50%': { transform: 'translateY(-12px)' } },
      },
    },
  },
  plugins: [require('@tailwindcss/forms'), require('@tailwindcss/typography')],
};
