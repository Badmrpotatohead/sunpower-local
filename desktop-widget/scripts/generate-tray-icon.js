'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ASSETS_DIR = path.join(ROOT, 'assets');
const SVG_PATH = path.join(ASSETS_DIR, 'tray-icon.svg');
const ICO_PATH = path.join(ASSETS_DIR, 'tray-icon.ico');
const SUN = { r: 245, g: 166, b: 35, a: 255 };

function ensureAssetsDir() {
  fs.mkdirSync(ASSETS_DIR, { recursive: true });
}

function writeSvg() {
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">',
    '<circle cx="32" cy="32" r="12" fill="#F5A623"/>',
    '<g stroke="#F5A623" stroke-width="6" stroke-linecap="round">',
    '<path d="M32 6v10M32 48v10M6 32h10M48 32h10"/>',
    '<path d="M14 14l7 7M43 43l7 7M50 14l-7 7M21 43l-7 7"/>',
    '</g>',
    '</svg>',
  ].join('');
  fs.writeFileSync(SVG_PATH, svg);
}

function setPixel(pixels, size, x, y, color) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  const index = (y * size + x) * 4;
  pixels[index] = color.b;
  pixels[index + 1] = color.g;
  pixels[index + 2] = color.r;
  pixels[index + 3] = color.a;
}

function drawCircle(pixels, size, cx, cy, radius) {
  const min = Math.floor(cx - radius - 1);
  const max = Math.ceil(cx + radius + 1);
  for (let y = min; y <= max; y += 1) {
    for (let x = min; x <= max; x += 1) {
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      const distance = Math.sqrt((dx * dx) + (dy * dy));
      if (distance <= radius) setPixel(pixels, size, x, y, SUN);
    }
  }
}

function drawLine(pixels, size, x1, y1, x2, y2, width) {
  const steps = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1)) * 2;
  const radius = width / 2;
  for (let i = 0; i <= steps; i += 1) {
    const t = steps === 0 ? 0 : i / steps;
    const x = x1 + ((x2 - x1) * t);
    const y = y1 + ((y2 - y1) * t);
    drawCircle(pixels, size, x, y, radius);
  }
}

function createDib(size) {
  const pixels = Buffer.alloc(size * size * 4);
  const center = size / 2;
  const bodyRadius = size * 0.19;
  const inner = size * 0.30;
  const outer = size * 0.43;
  const stroke = Math.max(2, Math.round(size * 0.09));
  const directions = [
    [0, -1], [0, 1], [-1, 0], [1, 0],
    [-0.707, -0.707], [0.707, 0.707], [0.707, -0.707], [-0.707, 0.707],
  ];

  drawCircle(pixels, size, center, center, bodyRadius);
  for (const [dx, dy] of directions) {
    drawLine(
      pixels,
      size,
      center + (dx * inner),
      center + (dy * inner),
      center + (dx * outer),
      center + (dy * outer),
      stroke,
    );
  }

  const header = Buffer.alloc(40);
  header.writeUInt32LE(40, 0);
  header.writeInt32LE(size, 4);
  header.writeInt32LE(size * 2, 8);
  header.writeUInt16LE(1, 12);
  header.writeUInt16LE(32, 14);
  header.writeUInt32LE(0, 16);
  header.writeUInt32LE(size * size * 4, 20);

  const bottomUp = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const sourceStart = y * size * 4;
    const targetStart = (size - 1 - y) * size * 4;
    pixels.copy(bottomUp, targetStart, sourceStart, sourceStart + (size * 4));
  }

  const mask = Buffer.alloc(Math.ceil(size / 32) * 4 * size);
  return Buffer.concat([header, bottomUp, mask]);
}

function writeIco() {
  const sizes = [16, 32];
  const images = sizes.map((size) => ({ size, data: createDib(size) }));
  const headerSize = 6 + (images.length * 16);
  const icoHeader = Buffer.alloc(headerSize);
  icoHeader.writeUInt16LE(0, 0);
  icoHeader.writeUInt16LE(1, 2);
  icoHeader.writeUInt16LE(images.length, 4);

  let offset = headerSize;
  images.forEach((image, index) => {
    const entry = 6 + (index * 16);
    icoHeader.writeUInt8(image.size === 256 ? 0 : image.size, entry);
    icoHeader.writeUInt8(image.size === 256 ? 0 : image.size, entry + 1);
    icoHeader.writeUInt8(0, entry + 2);
    icoHeader.writeUInt8(0, entry + 3);
    icoHeader.writeUInt16LE(1, entry + 4);
    icoHeader.writeUInt16LE(32, entry + 6);
    icoHeader.writeUInt32LE(image.data.length, entry + 8);
    icoHeader.writeUInt32LE(offset, entry + 12);
    offset += image.data.length;
  });

  fs.writeFileSync(ICO_PATH, Buffer.concat([icoHeader, ...images.map((image) => image.data)]));
}

ensureAssetsDir();
writeSvg();
writeIco();
console.log(`Generated ${path.relative(ROOT, SVG_PATH)} and ${path.relative(ROOT, ICO_PATH)}`);
