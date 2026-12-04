import { build } from 'esbuild';
await build({ entryPoints:['src/browser/markdown.tsx'], outfile:'public/willowbay/markdown.bundle.js', bundle:true,
  minify:true, format:'iife', platform:'browser', target:['es2022'], jsx:'automatic',
  define:{'process.env.NODE_ENV':'"production"'}, legalComments:'none' });

await import('./build-village-art.mjs');
