/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the same safe React Markdown component rendered in the browser. */
const test = require('node:test'), assert = require('node:assert/strict'), path = require('node:path');
const React = require('react'), { renderToStaticMarkup } = require('react-dom/server');
const build = require('esbuild').buildSync({entryPoints:[path.join(__dirname,'../src/browser/markdown-content.tsx')],bundle:true,platform:'node',format:'cjs',jsx:'automatic',write:false,external:['react','react/jsx-runtime']});
const loaded={exports:{}};
new Function('module','exports','require',build.outputFiles[0].text)(loaded,loaded.exports,require);
const { Markdown, safeHref }=loaded.exports;
const render=text=>renderToStaticMarkup(React.createElement(Markdown,{text}));
test('safe Markdown never renders raw HTML, executable links or remote images',()=>{
 const html=render('<script>alert(1)</script>\n\n<img src="x" onerror="alert(1)">\n\n[bad](javascript:alert(1))\n\n![tracking](https://evil.invalid/pixel.png)');
 assert.doesNotMatch(html,/<script|<img|onerror|href="javascript:|evil\.invalid/);
 for(const value of ['javascript:alert(1)','data:text/html,test','//evil.invalid','https://user:pass@evil.invalid','/auth/signout'])assert.equal(safeHref(value),'');
 assert.equal(safeHref('#listings/live/lst_abc123'),'#listings/live/lst_abc123');
});
test('GFM tables, code indentation and safe external links survive the actual renderer',()=>{
 const html=render('| Work | Scope |\n| --- | --- |\n| API | One file |\n\n```python\nif ready:\n    persist()\n```\n\n[docs](https://example.com/docs)');
 assert.match(html,/<table>/);assert.match(html,/<th>Work<\/th>/);assert.match(html,/if ready:\n    persist\(\)/);
 assert.match(html,/href="https:\/\/example.com\/docs" target="_blank" rel="noopener noreferrer"/);
});
