const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');

function pruneOldScreenshots(dir, keep = 20) {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((f) => /^shot-\d+\.png$/.test(f))
      .sort()
      .reverse();
    for (const old of files.slice(keep)) {
      try {
        fs.unlinkSync(path.join(dir, old));
      } catch (e) {}
    }
  } catch (e) {}
}

function captureScreen() {
  return new Promise((resolve, reject) => {
    const dir = path.join(app.getPath('userData'), 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `shot-${Date.now()}.png`);
    const script = [
      'Add-Type -AssemblyName System.Windows.Forms,System.Drawing',
      '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds',
      '$bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height',
      '$g=[System.Drawing.Graphics]::FromImage($bmp)',
      '$g.CopyFromScreen($b.X,$b.Y,0,0,$bmp.Size)',
      `$bmp.Save('${file.replace(/'/g, "''")}',[System.Drawing.Imaging.ImageFormat]::Png)`,
      '$g.Dispose();$bmp.Dispose()'
    ].join('; ');
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      windowsHide: true
    });
    let err = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { child.kill(); } catch (e) {}
      reject(new Error('屏幕截图超时'));
    }, 15000);
    child.stderr.on('data', (d) => {
      err += d.toString();
      if (err.length > 16384) err = err.slice(-16384);
    });
    child.on('error', (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0 || !fs.existsSync(file)) {
        reject(new Error(err.trim() || '截图失败'));
        return;
      }
      const b64 = fs.readFileSync(file).toString('base64');
      pruneOldScreenshots(dir, 20);
      resolve({ path: file, dataUrl: `data:image/png;base64,${b64}`, width: null, height: null });
    });
  });
}

module.exports = { captureScreen };
