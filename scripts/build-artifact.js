// renderer/ 의 실제 화면 파일을 하나의 HTML(아티팩트용)로 묶는다. 결과: artifact/index.html
// 예시 데이터로 동작하는 미리보기이며, 실제 앱 데이터와는 연결되지 않는다.
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');
// 인라인 <script> 안에서 </script 가 페이지를 끊지 않게 한다
const safeJs = (s) => s.replace(/<\/script/gi, '<\\/script');

const page = read('renderer/index.html');
let body = page.slice(page.indexOf('<body>') + 6, page.indexOf('</body>'));
body = body.replace(/<script[^>]*><\/script>\s*/g, '');

const exampleBar =
  '<div id="example-note" class="example-note">미리보기 · 아래 일정과 할 일은 예시예요. 실제 앱 데이터와는 연결되어 있지 않아요.</div>\n';

const fcCss = ['skeleton.css', 'themes/classic/theme.css', 'themes/classic/palette.css']
  .map((f) => read(`node_modules/fullcalendar/${f}`))
  .join('\n');

const extraCss = `
.example-note { background: #fff8e1; color: #6b5200; font-size: 12px; padding: 6px 16px; border-bottom: 1px solid #f1e0a6; }
.layout { padding-left: max(16px, env(safe-area-inset-left, 0px)); padding-right: max(16px, env(safe-area-inset-right, 0px)); }
.calendar { min-height: 640px; }
`;

const scripts = [
  'node_modules/fullcalendar/all/global.js',
  'node_modules/fullcalendar/themes/classic/global.js',
  'node_modules/fullcalendar/locales/ko/global.js',
  'scripts/artifact-shim.js',
  'renderer/renderer.js',
]
  .map((f) => `<script>\n${safeJs(read(f))}\n</script>`)
  .join('\n');

const out = `<title>일정 비서</title>
<meta name="claude:viewport-fit-sides" content="cover">
<style>
${fcCss}
${read('renderer/style.css')}
${extraCss}
</style>
${exampleBar}${body}
${scripts}
`;

fs.mkdirSync(path.join(root, 'artifact'), { recursive: true });
fs.writeFileSync(path.join(root, 'artifact', 'index.html'), out);
console.log(`artifact/index.html 생성 (${Math.round(out.length / 1024)}KB)`);
