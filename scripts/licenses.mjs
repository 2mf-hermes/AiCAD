import fs from 'node:fs';
import path from 'node:path';

// Build notices from the locked, installed runtime dependencies. No home paths
// or package-manager configuration are collected.
const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
const version = JSON.parse(fs.readFileSync('package.json', 'utf8')).version;
const sections = [
  `AiCAD ${version} — Third-party notices and source access\n\nAiCAD includes replicad-opencascadejs 1.2.1 and Open CASCADE Technology under GNU LGPL 2.1, with the OCCT exception where applicable. Their licenses, copyright notices and exception are reproduced below.\n\nCorresponding library sources, build inputs and replacement instructions accompany this release at:\nhttps://github.com/2mf-hermes/AiCAD/releases/tag/v${version}\nDownload AiCAD-Geometry-Sources-${version}.zip, GEOMETRY-SOURCES.md and the AiCAD source at the same release tag.\n\nYou may modify the LGPL library for your own use and reverse engineer this application to debug such modifications. There is no signature restriction on replacement libraries. Rebuild the application with your replacement using the instructions in GEOMETRY-SOURCES.md. These permissions do not limit rights granted by the applicable licenses.\n\nThe runtime library and dependencies are distributed without changes by AiCAD. Build tooling generates and links bindings according to the enclosed upstream configuration. This product uses the FreeType font engine.\n`,
  `AiCAD application\n${fs.readFileSync('LICENSE', 'utf8')}`,
];
const inventory = [];
for (const [dir, info] of Object.entries(lock.packages)) {
  if (!dir || info.dev) continue;
  if (!fs.existsSync(dir)) throw new Error(`Install locked dependency: ${dir}`);
  const notices = fs.readdirSync(dir).filter(n => /^(licen[sc]e|copying|notice)(\.|$|-)/i.test(n) && fs.statSync(path.join(dir, n)).isFile());
  if (!notices.length) throw new Error(`No license text: ${dir}`);
  const name = dir.replace(/^node_modules\//, '');
  sections.push(`${name} ${info.version} (${info.license})\n\n${notices.sort().map(n => `${n}\n${fs.readFileSync(path.join(dir, n), 'utf8')}`).join('\n\n')}`);
  inventory.push({ name, version: info.version, license: info.license, notices });
}
// pako's root file is MIT; its ported zlib implementation has additional terms.
const zlib = fs.readFileSync('node_modules/pako/lib/zlib/inflate.js', 'utf8');
sections.push('pako — zlib implementation\n' + zlib.slice(zlib.indexOf('// (C)'), zlib.indexOf('\nconst adler32')).replace(/^\/\/ ?/gm, ''));
for (const file of fs.readdirSync('public/licenses').filter(n => /\.txt$/i.test(n)).sort()) {
  sections.push(`${file}\n\n${fs.readFileSync(`public/licenses/${file}`, 'utf8')}`);
}
sections.push(`Bundled font\n\n${fs.readFileSync('public/fonts/OFL.txt', 'utf8')}`);
const text = sections.join('\n\n' + '='.repeat(72) + '\n\n').replace(/\r\n/g, '\n') + '\n';
fs.mkdirSync('src/licenses', { recursive: true });
fs.writeFileSync('src/licenses/THIRD-PARTY-NOTICES.txt', text);
fs.writeFileSync('THIRD-PARTY-NOTICES.txt', text);
fs.writeFileSync('runtime-licenses.json', JSON.stringify({ version, packages: inventory }, null, 2) + '\n');
console.log(`Collected ${inventory.length} runtime package notices for AiCAD ${version}.`);
