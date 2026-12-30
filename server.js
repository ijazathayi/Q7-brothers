import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

// Same security headers as vercel.json (kept here so local previews match production).
const CSP = "default-src 'self'; script-src 'self' 'sha256-Anj8s0t99oQITwKrN/SJSdLV6721iOb3F61VC2+UkTc='; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob: https: http:; connect-src 'self' https://q7-brothers-server.onrender.com http://localhost:* http://127.0.0.1:*; media-src 'self' blob: data:; worker-src 'self' blob:; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'";
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'SAMEORIGIN',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'Content-Security-Policy': CSP
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.glb': 'model/gltf-binary'
};

// Same clean URLs as the vercel.json rewrites.
const CLEAN_URLS = {
  '/founder': '/founder.html',
  '/returns': '/returns.html',
  '/account': '/account.html',
  '/custom-tshirts': '/custom-tshirts.html'
};

http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  let filePath = path.join(__dirname, urlPath === '/' ? 'index.html' : (CLEAN_URLS[urlPath] || urlPath));

  if (!filePath.startsWith(__dirname)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  // Unknown addresses get the 404 page with a real 404 status, never the home page.
  let status = 200;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    status = 404;
    filePath = path.join(__dirname, '404.html');
  }

  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(status, {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    ...SECURITY_HEADERS
  });
  fs.createReadStream(filePath).pipe(res);
}).listen(PORT, HOST, () => {
  console.log(`🛍️  Q7 Brothers Storefront running at http://localhost:${PORT}`);
});
