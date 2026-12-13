'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function deriveAesKey(dataDir) {
  const seed = process.env.APP_SECRET || process.env.ADMIN_PASSCODE || '';
  if (seed) return crypto.createHash('sha256').update('campus-review-secret:' + seed).digest();
  const dir = dataDir || path.resolve(__dirname, '..', '用户数据');
  fs.mkdirSync(dir, { recursive: true });
  const keyFile = path.join(dir, '.secret.key');
  if (fs.existsSync(keyFile)) {
    const raw = fs.readFileSync(keyFile, 'utf8').trim();
    if (/^[a-f0-9]{64}$/i.test(raw)) return Buffer.from(raw, 'hex');
  }
  const generated = crypto.randomBytes(32);
  fs.writeFileSync(keyFile, generated.toString('hex'), { mode: 0o600 });
  return generated;
}

function aesEncrypt(plain, dataDir) {
  const key = deriveAesKey(dataDir);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'aes:' + Buffer.concat([iv, tag, enc]).toString('base64');
}

function aesDecrypt(payload, dataDir) {
  const raw = Buffer.from(payload.slice(4), 'base64');
  if (raw.length < 28) throw new Error('已保存的密钥格式无效，请重新填写');
  const key = deriveAesKey(dataDir);
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const enc = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function dpapi(value, decrypt) {
  const op = decrypt ? 'Unprotect' : 'Protect';
  const input = decrypt ? '[Convert]::FromBase64String($v)' : '[Text.Encoding]::UTF8.GetBytes($v)';
  const result = decrypt ? '[Text.Encoding]::UTF8.GetString($b)' : '[Convert]::ToBase64String($b)';
  const code = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$v=[Console]::In.ReadToEnd();$b=[Security.Cryptography.ProtectedData]::${op}(${input},$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write(${result})`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], { input: value, encoding: 'utf8', windowsHide: true, timeout: 12000 });
  if (r.status !== 0 || r.error) throw new Error(decrypt ? '当前Windows账号无法解密密钥，请重新填写API密钥' : 'Windows密钥保护不可用，未保存明文密钥');
  return r.stdout.trim();
}

function protect(value, decrypt = false, dataDir = '') {
  if (decrypt) {
    if (typeof value === 'string' && value.startsWith('env:')) {
      const envVal = process.env[value.slice(4)];
      if (!envVal) throw new Error('云端环境变量未配置对应的 API 密钥');
      return envVal.trim();
    }
    if (typeof value === 'string' && value.startsWith('aes:')) {
      try { return aesDecrypt(value, dataDir); }
      catch { throw new Error('无法解密已保存的云端密钥（如更换过口令/密钥种子，请重新保存 API 密钥）'); }
    }
    if (process.platform !== 'win32') throw new Error('当前环境无法解密旧版 Windows 密钥，请重新填写 API 密钥');
    return dpapi(value, true);
  }
  if (process.platform !== 'win32' || process.env.CLOUD_MODE === '1' || process.env.APP_SECRET) {
    return aesEncrypt(value, dataDir);
  }
  return dpapi(value, false);
}

module.exports = { protect };
