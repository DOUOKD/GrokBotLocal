// 密钥仓：用 Electron safeStorage（Windows 下为 DPAPI）加密保存 API Key。
// grokbot.json 只保存 keyRef，不保存明文；secrets.json 独立存放，便于排除备份/导出。
const fs = require('fs');
const path = require('path');

let cache = null;
let cacheFile = '';

function secretsFile() {
  if (process.env.GROKBOT_SECRETS_FILE) return process.env.GROKBOT_SECRETS_FILE;
  const { app } = require('electron');
  return path.join(app.getPath('userData'), 'secrets.json');
}

function encryptionAvailable() {
  if (process.env.GROKBOT_SECRETS_PLAIN === '1') return false;
  try {
    const { safeStorage } = require('electron');
    return Boolean(safeStorage && safeStorage.isEncryptionAvailable());
  } catch (e) {
    return false;
  }
}

function load() {
  const file = secretsFile();
  if (cache && cacheFile === file) return cache;
  cacheFile = file;
  cache = { version: 1, items: {} };
  try {
    if (fs.existsSync(file)) {
      const raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        cache = {
          version: 1,
          items: parsed.items && typeof parsed.items === 'object' ? parsed.items : {}
        };
      }
    }
  } catch (e) {
    // 损坏时保留空仓，避免启动失败；调用方会得到 null 并提示重新填写
    cache = { version: 1, items: {} };
  }
  return cache;
}

function save(data) {
  const file = secretsFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  cache = data;
  cacheFile = file;
}

function encipher(value) {
  const text = String(value == null ? '' : value);
  if (!text) return '';
  if (encryptionAvailable()) {
    const { safeStorage } = require('electron');
    const buf = safeStorage.encryptString(text);
    return 'enc:v1:' + buf.toString('base64');
  }
  return 'plain:v1:' + Buffer.from(text, 'utf8').toString('base64');
}

function decipher(stored) {
  const s = String(stored || '');
  if (!s) return '';
  try {
    if (s.startsWith('enc:v1:')) {
      const { safeStorage } = require('electron');
      const buf = Buffer.from(s.slice('enc:v1:'.length), 'base64');
      return safeStorage.decryptString(buf);
    }
    if (s.startsWith('plain:v1:')) {
      return Buffer.from(s.slice('plain:v1:'.length), 'base64').toString('utf8');
    }
  } catch (e) {
    return '';
  }
  return '';
}

function setKey(ref, value) {
  const key = String(ref || '').trim();
  if (!key) throw new Error('缺少密钥引用');
  if (!value) return removeKey(key);
  const data = load();
  data.items[key] = encipher(value);
  save(data);
  return key;
}

function getKey(ref) {
  const key = String(ref || '').trim();
  if (!key) return '';
  const data = load();
  return decipher(data.items[key]);
}

function hasKey(ref) {
  const key = String(ref || '').trim();
  if (!key) return false;
  const data = load();
  return Boolean(data.items[key]);
}

function removeKey(ref) {
  const key = String(ref || '').trim();
  if (!key) return false;
  const data = load();
  if (!(key in data.items)) return false;
  delete data.items[key];
  save(data);
  return true;
}

function mask(value) {
  const s = String(value || '');
  if (!s) return '';
  if (s.length <= 8) return s.slice(0, 1) + '***' + s.slice(-1);
  return s.slice(0, 4) + '...' + s.slice(-4);
}

module.exports = {
  secretsFile,
  encryptionAvailable,
  setKey,
  getKey,
  hasKey,
  removeKey,
  mask
};
