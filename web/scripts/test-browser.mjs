import { createServer } from 'node:http';
import { readFile, readdir, realpath, mkdir, writeFile, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const publicRoot = await realpath(join(webRoot, 'public'));
const testsRoot = join(webRoot, 'tests'), output = join(webRoot, 'test-results/browser');
await mkdir(output, {recursive:true});
const fixtures = (await readdir(testsRoot)).filter(file => file.endsWith('.browser.cjs')).sort();
if (!fixtures.length) throw new Error('No browser fixtures found.');
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png','.svg':'image/svg+xml','.ico':'image/x-icon','.woff2':'font/woff2','.mp3':'audio/mpeg'};
const server = createServer(async (request,response) => {
  if (!['GET','HEAD'].includes(request.method)) { request.resume(); response.writeHead(405,{'Allow':'GET, HEAD'}); response.end(); return; }
  try {
    const url = new URL(request.url, 'http://fixture');
    const file = await realpath(resolve(publicRoot,'.'+decodeURIComponent(url.pathname)));
    if (!file.startsWith(publicRoot + sep) || !(await stat(file)).isFile()) throw new Error('Outside fixture assets.');
    const data = await readFile(file);
    response.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Content-Length':data.length,'Cache-Control':'no-store'});
    response.end(request.method === 'HEAD' ? undefined : data);
  } catch { response.writeHead(404,{'Content-Type':'application/json','Cache-Control':'no-store'}); response.end('{"error":"Not a fixture asset"}'); }
});
server.keepAliveTimeout = 1000;
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
// No app/provider credentials, live origins, browser profiles or inherited preload code reach a fixture.
const inherited = ['PATH','HOME','USERPROFILE','SystemRoot','WINDIR','TMP','TEMP','TMPDIR','LANG','LC_ALL','CI','PLAYWRIGHT_BROWSERS_PATH','CHROME_EXECUTABLE'];
const env = Object.fromEntries(inherited.filter(key => process.env[key] !== undefined).map(key => [key,process.env[key]]));
Object.assign(env,{DIGISHELF_TEST_URL:origin,DIGISHELF_TEST_OUTPUT:output,PLAYWRIGHT_MODULE:join(testsRoot,'browser-fixture.cjs')});
const results = [], active = new Set(); let expired = false;
function terminate(child) {
  try { if (process.platform !== 'win32') process.kill(-child.pid,'SIGTERM'); else child.kill('SIGTERM'); } catch { /* Already exited. */ }
}
const deadline = setTimeout(() => { expired = true; process.exitCode = 1; for (const child of active) terminate(child); },6*60*1000);
const interrupted = () => { expired = true; process.exitCode = 130; for (const child of active) terminate(child); };
process.on('SIGINT',interrupted); process.on('SIGTERM',interrupted);
async function run(file) {
  if (expired) throw new Error('Browser suite exceeded its six-minute limit.');
  const source = await readFile(join(testsRoot,file),'utf8');
  if (!source.includes('PLAYWRIGHT_MODULE')) throw new Error(file + ' must use the local-only browser fixture wrapper.');
  const started = Date.now(); console.log('\n[browser] ' + file);
  await new Promise((resolve,reject) => {
    const child = spawn(process.execPath,[join(testsRoot,file)],{cwd:webRoot,env,stdio:'inherit',detached:process.platform!=='win32'});
    active.add(child); let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; terminate(child); },90_000);
    const cleanup = () => { clearTimeout(timer); active.delete(child); };
    child.once('error',error => { cleanup(); reject(error); });
    child.once('exit',(code,signal) => { cleanup();
      if (code === 0 && !timedOut && !expired) resolve();
      else reject(new Error(file + (timedOut ? ' exceeded its 90-second limit.' : expired ? ' stopped at the suite deadline.' : ' failed (' + (signal || code) + ').')));
    });
  });
  results.push({fixture:file,status:'passed',duration_ms:Date.now()-started});
}
let failure;
try { for (const file of fixtures) await run(file); }
catch (error) { failure = error; console.error(error.message); process.exitCode = 1; }
finally {
  clearTimeout(deadline); for (const child of active) terminate(child);
  process.removeListener('SIGINT',interrupted);process.removeListener('SIGTERM',interrupted);
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  await writeFile(join(output,'summary.json'),JSON.stringify({origin_scope:'isolated loopback fixtures',fixtures:results,error:failure?.message||null},null,2));
}
console.log('\n[browser] ' + results.length + '/' + fixtures.length + ' passed; results: ' + relative(webRoot,output));
