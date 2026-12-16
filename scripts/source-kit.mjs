import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
process.chdir(root);
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const manifest = JSON.parse(fs.readFileSync('geometry-sources.json', 'utf8'));
const output = path.resolve('dist-exe');
fs.mkdirSync(output, { recursive: true });
const scratch = fs.mkdtempSync(path.join(output, '.sources-'));
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const cache = process.argv[2] ? path.resolve(process.argv[2]) : null;
try {
  const verified = [];
  for (const entry of manifest.sources) {
    const cached = cache && path.join(cache, entry.filename);
    let bytes;
    if (cached && fs.existsSync(cached)) bytes = fs.readFileSync(cached);
    else {
      const response = await fetch(entry.url);
      if (!response.ok) throw new Error(`${entry.name}: download failed (${response.status})`);
      bytes = Buffer.from(await response.arrayBuffer());
    }
    if (digest(bytes) !== entry.sha256) throw new Error(`${entry.name}: source checksum mismatch`);
    fs.writeFileSync(path.join(scratch, entry.filename), bytes);
    verified.push(entry.filename);
  }
  const wasm = fs.readFileSync('node_modules/replicad-opencascadejs/dist/replicad_single.wasm');
  if (digest(wasm) !== manifest.wasmSHA256) throw new Error('Locked WASM does not match source manifest');
  for (const name of ['GEOMETRY-SOURCES.md', 'geometry-sources.json', 'THIRD-PARTY-NOTICES.txt', 'LICENSE', 'package-lock.json']) {
    fs.copyFileSync(name, path.join(scratch, name));
  }
  const localFiles = Object.fromEntries(fs.readdirSync(scratch).sort().map(n => [n, digest(fs.readFileSync(path.join(scratch, n)))]));
  fs.writeFileSync(path.join(scratch, 'CONTENTS.json'), JSON.stringify({ version, files: localFiles }, null, 2) + '\n');
  fs.mkdirSync(output, { recursive: true });
  const archive = path.join(output, `AiCAD-Geometry-Sources-${version}.zip`);
  const ps = spawnSync('powershell.exe', ['-NoProfile', '-Command', 'Compress-Archive -Path (Join-Path $env:AICAD_KIT_INPUT "*") -DestinationPath $env:AICAD_KIT_OUTPUT -Force'], {
    env: { ...process.env, AICAD_KIT_INPUT: scratch, AICAD_KIT_OUTPUT: archive }, stdio: 'inherit',
  });
  if (ps.status !== 0) throw new Error('Source archive creation failed');
  for (const name of ['THIRD-PARTY-NOTICES.txt', 'GEOMETRY-SOURCES.md']) fs.copyFileSync(name, path.join(output, name));
  console.log(`Packaged ${verified.length} pinned source archives: ${path.basename(archive)}`);
} finally {
  fs.rmSync(scratch, { recursive: true, force: true });
}
