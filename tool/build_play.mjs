// play.html 만들기 (게임 폴더에서: npm i esbuild 한 다음 node tools/build_play.mjs): 모든 JS와 CSS를 한 파일에 넣어서 서버 없이 파일만 열어도 되게
import * as esbuild from 'esbuild';
import fs from 'fs';
import path from 'path';
const root = path.resolve(process.argv[2] || '.') + '/';
const out = await esbuild.build({
  entryPoints: [root + 'js/main.js'], bundle: true, format: 'iife', minify: true, write: false,
  target: ['es2020'], charset: 'utf8', legalComments: 'none',
});
let js = out.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const css = fs.readFileSync(root + 'css/style.css', 'utf8').replace(/<\/style/gi, '<\\/style');
let html = fs.readFileSync(root + 'index.html', 'utf8');
const drop = (re) => { const before = html; html = html.replace(re, ''); if (before === html) throw new Error('not found: ' + re); };
drop(/<link rel="manifest"[^>]*>\n?/);
drop(/<link rel="apple-touch-icon"[^>]*>\n?/);
drop(/<meta name="claude:search"[^>]*>\n?/);
const cssTag = '<link rel="stylesheet" href="css/style.css">';
if (!html.includes(cssTag)) throw new Error('css tag');
html = html.replace(cssTag, () => `<style>\n${css}\n</style>`);
const jsTag = '<script type="module" src="js/main.js"></script>';
if (!html.includes(jsTag)) throw new Error('js tag');
html = html.replace(jsTag, () => `<script>\n${js}\n</script>`);
html = html.replace('<head>', '<head>\n<!-- 이 파일 하나만 열면 바로 플레이돼요 (index.html과 같은 게임을 한 파일로 묶은 것). 원본 코드는 js, css 폴더에 있어요. -->');
fs.writeFileSync(root + 'play.html', html);
console.log('play.html', (html.length / 1024).toFixed(0) + 'KB');
