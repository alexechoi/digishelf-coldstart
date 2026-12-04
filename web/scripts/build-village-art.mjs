import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

export const names = [
  'christmas-market.webp', 'you-sprite.webp', 'you-walk.webp', 'you-thinking.webp',
  'scout-walk.webp', 'scribe-walk.webp', 'wayfinder-walk.webp', 'editor-walk.webp',
  'scout-thinking.webp', 'scribe-thinking.webp', 'wayfinder-thinking.webp', 'editor-thinking.webp',
  '01-navy-blazer-walk.webp', '02-black-blazer-walk.webp', '03-navy-hoodie-walk.webp',
  '04-white-tee-walk.webp', '05-striped-sweater-walk.webp', '06-black-jacket-walk.webp',
  '07-round-glasses-walk.webp', '08-david-walk.webp',
];
export function publicOrigin(value) {
  try {
    const url = new URL(value);
    if (!url.username && !url.password && !url.search && !url.hash && url.pathname === '/'
        && !/\s/.test(value) && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost','127.0.0.1','[::1]'].includes(url.hostname)))) return url.origin;
  } catch { /* Missing/invalid optional API origin uses the bundled local artwork. */ }
  return null;
}
const origin = publicOrigin(process.env.NEXT_PUBLIC_API_URL);
const assets = Object.fromEntries(await Promise.all(names.map(async name => {
  const pixels = await readFile(new URL('../public/willowbay/assets/' + name, import.meta.url));
  return [name, origin ? `${origin}/village-art/${createHash('sha256').update(pixels).digest('hex')}/${name}` : null];
})));
await build({entryPoints:['src/browser/village-art.js'],outfile:'public/willowbay/village-art.bundle.js',bundle:true,
  minify:true,format:'iife',platform:'browser',target:['es2022'],legalComments:'none',
  define:{__VILLAGE_ART__:JSON.stringify({assets})}});
