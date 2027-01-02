/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    './*.html',
    './js/*.js'
  ],
  safelist: [
    'bg-red-500',
    'bg-green-500',
    'bg-blue-500',
    'bg-yellow-500',
    'bg-pink-600',
    'bg-emerald-500',
    'translate-x-6',
    'translate-x-0',
    '-translate-x-full',
    '-translate-y-full',
    'opacity-0',
    'opacity-100',
    'rotate-180',
    'hidden',
    'flex',
    'grid',
    'block',
    'inline-block'
  ],
  theme: {
    extend: {}
  },
  plugins: []
};
