// 将标签版本（如 v1.0.0）写入 tauri.conf.json、package.json、Cargo.toml。
// 未传参数或非 v* 引用（如手动触发的分支名）时不做任何修改。
import { readFileSync, writeFileSync } from 'node:fs';

const tag = process.argv[2];
if (!tag || !tag.startsWith('v')) {
  process.exit(0);
}

const version = tag.replace(/^v/, '');
if (!/^\d+\.\d+\.\d+/.test(version)) {
  console.error(`无法识别的版本标签：${tag}`);
  process.exit(1);
}

const files = [
  ['src-tauri/tauri.conf.json', /"version":\s*"[^"]*"/, `"version": "${version}"`],
  ['package.json', /"version":\s*"[^"]*"/, `"version": "${version}"`],
  ['src-tauri/Cargo.toml', /^version\s*=\s*"[^"]*"/m, `version = "${version}"`],
];

for (const [file, pattern, replacement] of files) {
  const content = readFileSync(file, 'utf8');
  writeFileSync(file, content.replace(pattern, replacement));
  console.log(`${file} -> ${version}`);
}
