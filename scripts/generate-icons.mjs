// Rasterizes build/icon.svg into the PNG/ICO assets used by Electron,
// the tray and the Windows installer. All outputs are derived from one SVG.
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import pngToIco from 'png-to-ico';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_SVG = path.join(ROOT, 'build', 'icon.svg');
const BUILD_DIR = path.join(ROOT, 'build');
const ASSETS_DIR = path.join(ROOT, 'src', 'assets');
const ICO_SIZES = [256, 128, 64, 48, 32, 16];

async function renderPng(svg, size, outPath) {
  await sharp(svg, { density: 384 })
    .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toFile(outPath);
}

async function main() {
  const svg = await fs.readFile(SRC_SVG);
  await fs.mkdir(BUILD_DIR, { recursive: true });
  await fs.mkdir(ASSETS_DIR, { recursive: true });

  const iconPng = path.join(BUILD_DIR, 'icon.png');
  await renderPng(svg, 256, iconPng);
  await fs.copyFile(iconPng, path.join(ASSETS_DIR, 'icon.png'));

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dissonance-icons-'));
  try {
    const pngPaths = [];
    for (const size of ICO_SIZES) {
      const out = path.join(tmpDir, `icon-${size}.png`);
      await renderPng(svg, size, out);
      pngPaths.push(out);
    }
    const ico = await pngToIco(pngPaths);
    const iconIco = path.join(BUILD_DIR, 'icon.ico');
    await fs.writeFile(iconIco, ico);
    await fs.copyFile(iconIco, path.join(ASSETS_DIR, 'icon.ico'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }

  await renderPng(svg, 32, path.join(ASSETS_DIR, 'tray.png'));

  console.log('Generated build/icon.png, build/icon.ico, src/assets/icon.png, src/assets/icon.ico, src/assets/tray.png');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
