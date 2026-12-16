// Renders assets/icon.svg to assets/icon.ico (16-256 px, PNG entries) and tray PNGs.
// Run: node_modules/electron/dist/electron.exe scripts/make-icons.js
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const A = path.join(__dirname, '..', 'assets');
const svg = fs.readFileSync(path.join(A, 'icon.svg'), 'utf8');

// Draws the SVG on a canvas in a hidden page and reads the PNG back (no screen capture needed).
async function render(w, size) {
  const b64 = await w.webContents.executeJavaScript(`new Promise((ok, no) => {
    const img = new Image(); img.onerror = () => no(new Error('svg load failed'));
    img.onload = () => { const c = document.createElement('canvas'); c.width = c.height = ${size};
      const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(img, 0, 0, ${size}, ${size});
      ok(c.toDataURL('image/png').split(',')[1]); };
    img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
  })`);
  return Buffer.from(b64, 'base64');
}

// ICO with PNG-compressed entries (supported since Vista).
function ico(pngs) {
  const head = Buffer.alloc(6 + 16 * pngs.length);
  head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let off = head.length;
  pngs.forEach(({ size, png }, i) => {
    const e = 6 + 16 * i;
    head[e] = size >= 256 ? 0 : size; head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4); head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(png.length, e + 8); head.writeUInt32LE(off, e + 12);
    off += png.length;
  });
  return Buffer.concat([head, ...pngs.map((p) => p.png)]);
}

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('about:blank');
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngs = [];
  for (const size of sizes) pngs.push({ size, png: await render(w, size) });
  fs.writeFileSync(path.join(A, 'icon.ico'), ico(pngs));
  fs.writeFileSync(path.join(A, 'icon.png'), pngs.at(-1).png);
  fs.writeFileSync(path.join(A, 'tray.png'), pngs.find((p) => p.size === 16).png);
  fs.writeFileSync(path.join(A, 'tray@2x.png'), pngs.find((p) => p.size === 32).png);
  console.log('icons written', pngs.map((p) => `${p.size}:${p.png.length}`).join(' '));
  app.quit();
});
