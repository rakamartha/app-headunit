// Local-only manual/browser test server; serves assets plus test fixtures, never project secrets.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../app/src/main/assets');
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webp': 'image/webp', '.ttf': 'font/ttf' };
const server = http.createServer((req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    let file;
    if (name === '/studio-test.html') file = path.join(__dirname, 'studio-test.html');
    else if (name === '/studio-fixture.html') file = path.join(__dirname, 'studio-fixture.html');
    else { file = path.resolve(root, '.' + (name === '/' ? '/index.html' : name)); if (!file.startsWith(root + path.sep)) { res.writeHead(403).end(); return; } }
    fs.readFile(file, (error, data) => { if (error) { res.writeHead(404).end(); return; } res.setHeader('Content-Type', mime[path.extname(file)] || 'application/octet-stream'); res.setHeader('Cache-Control', 'no-store'); res.end(data); });
});
server.listen(8791, '127.0.0.1', () => console.log('Studio tests: http://127.0.0.1:8791/studio-test.html'));
