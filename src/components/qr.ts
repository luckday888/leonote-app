// qr.js：无第三方依赖的 QR Code 生成器（字节模式、纠错等级 L）。
// 仅用于把 otpauth URI 绘制到 Canvas；支持版本 1–40，覆盖长用户名场景。

const ECC_PER_BLOCK: readonly number[] = [
  0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18,
  20, 24, 26, 30, 22, 24, 28, 30, 28, 28,
  28, 28, 30, 30, 26, 28, 30, 30, 30, 30,
  30, 30, 30, 30, 30, 30, 30, 30, 30, 30,
];
const NUM_BLOCKS: readonly number[] = [
  0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4,
  4, 4, 4, 4, 6, 6, 6, 6, 7, 8,
  8, 9, 9, 10, 12, 12, 12, 13, 14, 15,
  16, 17, 18, 19, 19, 20, 21, 22, 24, 25,
];

type Matrix = boolean[][];
type SetFunction = (x: number, y: number, dark: boolean) => void;

// drawQRCode 将文本编码为二维码并绘制黑白模块，四周保留 4 模块静区。
export function drawQRCode(canvas: HTMLCanvasElement, text: string): void {
  const bytes = new TextEncoder().encode(text);
  let version = 0;
  let data: number[] | null = null;
  for (let candidate = 1; candidate <= 40; candidate += 1) {
    const capacity = numDataCodewords(candidate) * 8;
    const needed = 4 + (candidate <= 9 ? 8 : 16) + bytes.length * 8;
    if (needed <= capacity) {
      version = candidate;
      data = encodeData(bytes, candidate, capacity);
      break;
    }
  }
  if (!data) throw new Error('验证器链接过长，请改用手动输入密钥');

  const size = version * 4 + 17;
  const modules: Matrix = Array.from({ length: size }, () => Array(size).fill(false));
  const functions: Matrix = Array.from({ length: size }, () => Array(size).fill(false));
  const setFunction: SetFunction = (x, y, dark) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    modules[y][x] = dark;
    functions[y][x] = true;
  };

  drawFunctionPatterns(version, modules, functions, setFunction);
  drawCodewords(addErrorCorrection(data, version), modules, functions);
  applyMaskZero(modules, functions);
  drawFormatBits(0, size, setFunction);
  render(canvas, modules);
}

function numDataCodewords(version: number): number {
  return Math.floor(numRawDataModules(version) / 8)
    - ECC_PER_BLOCK[version] * NUM_BLOCKS[version];
}

function numRawDataModules(version: number): number {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const aligns = Math.floor(version / 7) + 2;
    result -= (25 * aligns - 10) * aligns - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function encodeData(bytes: Uint8Array, version: number, capacityBits: number): number[] {
  const bits: number[] = [];
  const append = (value: number, length: number): void => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  append(0x4, 4); // 字节模式
  append(bytes.length, version <= 9 ? 8 : 16);
  bytes.forEach((b) => append(b, 8));
  append(0, Math.min(4, capacityBits - bits.length));
  append(0, (8 - (bits.length % 8)) % 8);
  for (let pad = 0xec; bits.length < capacityBits; pad ^= 0xec ^ 0x11) append(pad, 8);
  const result: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let value = 0;
    for (let j = 0; j < 8; j += 1) value = (value << 1) | bits[i + j];
    result.push(value);
  }
  return result;
}

// addErrorCorrection 按 QR 规范把数据码字分块，各块独立计算 RS 纠错码，
// 再分两段交织：先按块交织数据段，再按块交织纠错段。
// 注意不能把数据段与纠错段混在一次循环里交织：短块的数据段比长块少一个码字，
// 混织会错位并丢失每个短块的第 0 个纠错码字，导致纠错码整体前移、末位码字缺失，
// 生成的二维码无法被扫码器识别（RS 校验不通过）。
function addErrorCorrection(data: number[], version: number): number[] {
  const blockCount = NUM_BLOCKS[version];
  const eccLength = ECC_PER_BLOCK[version];
  const rawCodewords = Math.floor(numRawDataModules(version) / 8);
  const shortBlocks = blockCount - (rawCodewords % blockCount);
  const shortBlockLength = Math.floor(rawCodewords / blockCount);
  const shortDataLength = shortBlockLength - eccLength;
  const divisor = reedSolomonDivisor(eccLength);

  const dataBlocks: number[][] = [];
  const eccBlocks: number[][] = [];
  let offset = 0;
  for (let i = 0; i < blockCount; i += 1) {
    // 短块（数量为 shortBlocks）的数据段比长块少一个码字。
    const dataLength = shortDataLength + (i < shortBlocks ? 0 : 1);
    const part = data.slice(offset, offset + dataLength);
    offset += dataLength;
    dataBlocks.push(part);
    eccBlocks.push(reedSolomonRemainder(part, divisor));
  }

  const result: number[] = [];
  // 数据段交织：前 shortDataLength 轮所有块都参与，最后一轮只有长块参与。
  for (let i = 0; i < shortDataLength + 1; i += 1) {
    for (let j = 0; j < blockCount; j += 1) {
      if (i < dataBlocks[j].length) result.push(dataBlocks[j][i]);
    }
  }
  // 纠错段交织：每块的纠错码字等长，逐轮交错。
  for (let i = 0; i < eccLength; i += 1) {
    for (let j = 0; j < blockCount; j += 1) {
      result.push(eccBlocks[j][i]);
    }
  }
  return result;
}

function reedSolomonDivisor(degree: number): number[] {
  const result: number[] = Array(degree).fill(0);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function reedSolomonRemainder(data: number[], divisor: number[]): number[] {
  const result: number[] = Array(divisor.length).fill(0);
  data.forEach((b) => {
    const factor = b ^ result.shift()!;
    result.push(0);
    divisor.forEach((coefficient, i) => {
      result[i] ^= gfMultiply(coefficient, factor);
    });
  });
  return result;
}

function gfMultiply(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function drawFunctionPatterns(version: number, modules: Matrix, functions: Matrix, set: SetFunction): void {
  const size = modules.length;
  for (let i = 0; i < size; i += 1) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  drawFinder(3, 3, set);
  drawFinder(size - 4, 3, set);
  drawFinder(3, size - 4, set);

  const aligns = alignmentPositions(version);
  aligns.forEach((x, i) => {
    aligns.forEach((y, j) => {
      if ((i === 0 && j === 0) || (i === 0 && j === aligns.length - 1)
        || (i === aligns.length - 1 && j === 0)) return;
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          set(x + dx, y + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    });
  });

  drawFormatBits(0, size, set); // 先占位，确保数据与掩码不会覆盖格式区。
  if (version >= 7) {
    let remainder = version;
    for (let i = 0; i < 12; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 11) * 0x1f25);
    const bits = (version << 12) | remainder;
    for (let i = 0; i < 18; i += 1) {
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      set(a, b, dark);
      set(b, a, dark);
    }
  }
  // functions 参数由调用方统一持有，这里显式引用以避免误删格式占位语义。
  void functions;
}

function drawFinder(cx: number, cy: number, set: SetFunction): void {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const distance = Math.max(Math.abs(dx), Math.abs(dy));
      set(cx + dx, cy + dy, distance !== 2 && distance !== 4);
    }
  }
}

function alignmentPositions(version: number): number[] {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26
    : Math.floor((version * 4 + count * 2 + 1) / (count * 2 - 2)) * 2;
  const result = [6];
  for (let pos = version * 4 + 10; result.length < count; pos -= step) result.splice(1, 0, pos);
  return result;
}

function drawFormatBits(mask: number, size: number, set: SetFunction): void {
  const data = (1 << 3) | mask; // 纠错等级 L 的格式位为 01。
  let remainder = data;
  for (let i = 0; i < 10; i += 1) remainder = (remainder << 1) ^ ((remainder >>> 9) * 0x537);
  const bits = ((data << 10) | remainder) ^ 0x5412;
  const bit = (i: number): boolean => ((bits >>> i) & 1) !== 0;
  for (let i = 0; i <= 5; i += 1) set(8, i, bit(i));
  set(8, 7, bit(6));
  set(8, 8, bit(7));
  set(7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) set(14 - i, 8, bit(i));
  for (let i = 0; i < 8; i += 1) set(size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) set(8, size - 15 + i, bit(i));
  set(8, size - 8, true);
}

function drawCodewords(codewords: number[], modules: Matrix, functions: Matrix): void {
  const size = modules.length;
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vertical = 0; vertical < size; vertical += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vertical : vertical;
        if (!functions[y][x] && index < codewords.length * 8) {
          modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) !== 0;
          index += 1;
        }
      }
    }
  }
}

function applyMaskZero(modules: Matrix, functions: Matrix): void {
  for (let y = 0; y < modules.length; y += 1) {
    for (let x = 0; x < modules.length; x += 1) {
      if (!functions[y][x] && (x + y) % 2 === 0) modules[y][x] = !modules[y][x];
    }
  }
}

function render(canvas: HTMLCanvasElement, modules: Matrix): void {
  const quiet = 4;
  const scale = Math.max(2, Math.floor(280 / (modules.length + quiet * 2)));
  const pixels = (modules.length + quiet * 2) * scale;
  canvas.width = pixels;
  canvas.height = pixels;
  canvas.style.width = 'min(100%, 280px)';
  canvas.style.height = 'auto';
  canvas.style.aspectRatio = '1';
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', '双重验证绑定二维码');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法获取 Canvas 2D 上下文');
  context.imageSmoothingEnabled = false;
  context.fillStyle = '#fff';
  context.fillRect(0, 0, pixels, pixels);
  context.fillStyle = '#000';
  modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) context.fillRect((x + quiet) * scale, (y + quiet) * scale, scale, scale);
    });
  });
}
