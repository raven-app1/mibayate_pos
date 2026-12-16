import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function findPackageDir(startDir, packageName) {
  let current = startDir;
  while (true) {
    const candidate = path.join(current, 'node_modules', packageName, 'package.json');
    if (existsSync(candidate)) {
      return path.dirname(candidate);
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate installed package: ${packageName}`);
    }
    current = parent;
  }
}

function readJson(filePath) {
  return JSON.parse(readFileSync(filePath, 'utf8'));
}

const projectRoot = fileURLToPath(new URL('..', import.meta.url));
const barcodeDetectorDir = findPackageDir(projectRoot, 'barcode-detector');
const barcodeDetectorPkg = readJson(path.join(barcodeDetectorDir, 'package.json'));
const expectedVersion = barcodeDetectorPkg.dependencies?.['zxing-wasm'];

if (!expectedVersion) {
  throw new Error('Could not find zxing-wasm dependency version in barcode-detector/package.json.');
}

const nestedZxingDir = findPackageDir(barcodeDetectorDir, 'zxing-wasm');
const nestedZxingPkg = readJson(path.join(nestedZxingDir, 'package.json'));

if (nestedZxingPkg.version !== expectedVersion) {
  throw new Error(
    `zxing-wasm version mismatch: installed ${nestedZxingPkg.version}, barcode-detector expects ${expectedVersion}.`,
  );
}

const topLevelZxingDir = findPackageDir(projectRoot, 'zxing-wasm');
const topLevelZxingPkg = readJson(path.join(topLevelZxingDir, 'package.json'));

if (topLevelZxingPkg.version !== expectedVersion) {
  throw new Error(
    `Top-level zxing-wasm version mismatch: installed ${topLevelZxingPkg.version}, barcode-detector expects ${expectedVersion}.`,
  );
}

const wasmPath = path.join(topLevelZxingDir, 'dist', 'reader', 'zxing_reader.wasm');
if (!existsSync(wasmPath)) {
  throw new Error(`Missing WASM binary at ${wasmPath}`);
}

console.log(`zxing-wasm parity ok: ${topLevelZxingPkg.version}`);
