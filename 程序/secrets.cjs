'use strict';
const { spawnSync } = require('node:child_process');
function protect(value, decrypt = false) {
  if (process.platform !== 'win32') throw new Error('此版本的密钥保存仅支持Windows');
  const op = decrypt ? 'Unprotect' : 'Protect';
  const input = decrypt ? '[Convert]::FromBase64String($v)' : '[Text.Encoding]::UTF8.GetBytes($v)';
  const result = decrypt ? '[Text.Encoding]::UTF8.GetString($b)' : '[Convert]::ToBase64String($b)';
  const code = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$v=[Console]::In.ReadToEnd();$b=[Security.Cryptography.ProtectedData]::${op}(${input},$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write(${result})`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', code], { input: value, encoding: 'utf8', windowsHide: true, timeout: 12000 });
  if (r.status !== 0 || r.error) throw new Error(decrypt ? '当前Windows账号无法解密密钥，请重新填写API密钥' : 'Windows密钥保护不可用，未保存明文密钥');
  return r.stdout.trim();
}
module.exports = { protect };
