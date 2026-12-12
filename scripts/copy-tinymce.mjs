// 将锁定版本的 TinyMCE 运行时复制到本地构建产物，禁止运行时访问 CDN。
import { cpSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const source = resolve('public/vendor/tinymce');
const destination = resolve('dist/vendor/tinymce');
mkdirSync(destination, { recursive: true });
cpSync(source, destination, { recursive: true });
