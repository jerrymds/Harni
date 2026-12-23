// Cross-platform desktop packaging script for Windows, macOS, and Linux.
// Wraps workspace build, broken pnpm link cleanup, @harni/desktop dist execution,
// and installer artifact verification with SHA256 checksums.
import { execFileSync, execSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDistArgs } from '../apps/desktop/scripts/distArgs.mjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const monorepoRoot = path.resolve(scriptDir, '..');
const desktopDir = path.join(monorepoRoot, 'apps', 'desktop');
const webDistIndex = path.join(monorepoRoot, 'apps', 'web', 'dist', 'index.html');
const deployDir = path.join(desktopDir, '.deploy');
const releaseDir = path.join(desktopDir, 'release');

const INSTALLER_EXTENSIONS = new Set(['.exe', '.dmg', '.zip', '.appimage', '.deb']);

function quoteWinArg(arg) {
  if (arg === '') return '""';
  if (!/[\s"&|<>^()\\]/.test(arg)) return arg;
  let result = '"';
  let pendingBackslashes = 0;
  for (let i = 0; i < arg.length; i += 1) {
    const ch = arg[i];
    if (ch === '\\') {
      pendingBackslashes += 1;
      continue;
    }
    if (ch === '"') {
      result += '\\'.repeat(pendingBackslashes * 2 + 1) + '"';
    } else {
      result += '\\'.repeat(pendingBackslashes) + ch;
    }
    pendingBackslashes = 0;
  }
  result += '\\'.repeat(pendingBackslashes * 2) + '"';
  return result;
}

function runPnpm(args, opts = {}) {
  const execOpts = {
    cwd: monorepoRoot,
    stdio: 'inherit',
    ...opts,
  };
  if (process.platform === 'win32') {
    const cmd = ['pnpm', ...args.map(quoteWinArg)].join(' ');
    return execSync(cmd, execOpts);
  }
  return execFileSync('pnpm', args, execOpts);
}

function getPnpmVersion() {
  try {
    const output = runPnpm(['-v'], { stdio: 'pipe', encoding: 'utf8' });
    return String(output).trim();
  } catch (err) {
    throw new Error(
      `pnpm is required but could not be executed: ${err instanceof Error ? err.message : String(err)}`
    );
  }
}

function safeCleanDir(dir) {
  if (!fs.existsSync(dir)) return;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}

function removeBrokenLinks(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  let removedCount = 0;
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    let isBroken = false;
    try {
      fs.statSync(fullPath);
    } catch (err) {
      if (err && (err.code === 'ENOENT' || err.code === 'UNKNOWN')) {
        isBroken = true;
      }
    }
    if (isBroken) {
      try {
        fs.unlinkSync(fullPath);
        removedCount++;
        continue;
      } catch {
        try {
          fs.rmSync(fullPath, { recursive: false, force: true });
          removedCount++;
          continue;
        } catch {
          try {
            fs.rmdirSync(fullPath);
            removedCount++;
            continue;
          } catch {
            // Non-critical cleanup failure
          }
        }
      }
    } else {
      try {
        const lstat = fs.lstatSync(fullPath);
        if (lstat.isDirectory() && !lstat.isSymbolicLink()) {
          removedCount += removeBrokenLinks(fullPath);
        }
      } catch {
        // ignore
      }
    }
  }
  return removedCount;
}

function computeSha256(filePath) {
  const hash = createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      hash.update(buffer.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function printHelp() {
  console.log(`Usage: node scripts/package-desktop.mjs [options]

Platform & architecture options:
  --win, --mac, --linux      Target platform (defaults to current host OS)
  --platform=<win|mac|linux> Explicit target platform override
  --x64, --arm64, --universal Target architecture flag(s)
  --dir                      Build unpacked directory only (skip installer archive)

Packaging workflow options:
  --skip-install             Skip 'pnpm install'
  --skip-build               Skip root 'pnpm build'
  --clean                    Remove apps/desktop/.deploy, release, and dist before building
  --rebuild-pty              Run @electron/rebuild -f -w node-pty in deploy directory
  --output-dir=<dir>         Copy produced installers to an additional directory
  -h, --help                 Show this help message
`);
}

function parsePackageArgs(argv) {
  let skipInstall = false;
  let skipBuild = false;
  let clean = false;
  let outputDir = null;
  let help = false;
  const distArgTokens = [];

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === '-h' || token === '--help') {
      help = true;
      continue;
    }
    if (token === '--skip-install') {
      skipInstall = true;
      continue;
    }
    if (token === '--skip-build') {
      skipBuild = true;
      continue;
    }
    if (token === '--clean') {
      clean = true;
      continue;
    }
    if (token.startsWith('--output-dir=')) {
      const value = token.slice('--output-dir='.length).trim();
      if (!value) {
        throw new Error('Missing value for "--output-dir=".');
      }
      outputDir = value;
      continue;
    }
    if (token === '--output-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing value for "--output-dir".');
      }
      outputDir = next;
      i++;
      continue;
    }
    distArgTokens.push(token);
  }

  const distOptions = parseDistArgs(distArgTokens);
  return {
    help,
    skipInstall,
    skipBuild,
    clean,
    outputDir,
    distOptions,
  };
}

function collectInstallers(dir) {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const lower = entry.name.toLowerCase();
    if (lower.endsWith('.blockmap')) continue;
    const ext = path.extname(lower);
    if (INSTALLER_EXTENSIONS.has(ext)) {
      files.push(path.join(dir, entry.name));
    }
  }
  files.sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
  return files;
}

function main() {
  const startTime = Date.now();
  const parsed = parsePackageArgs(process.argv.slice(2));
  if (parsed.help) {
    printHelp();
    return;
  }

  const { skipInstall, skipBuild, clean, outputDir, distOptions } = parsed;
  const { platformFlag, archFlags, dirOnly, rebuildPty, extraArgs } = distOptions;

  console.log('========================================================');
  console.log('        Harni Desktop Application Packaging Tool        ');
  console.log('========================================================');
  console.log(`[package-desktop] Workspace: ${monorepoRoot}`);
  console.log(`[package-desktop] Host: ${process.platform} (${process.arch}) | Target: ${platformFlag}`);

  // 1. Check Node.js & pnpm
  const pnpmVersion = getPnpmVersion();
  console.log(`[package-desktop] Node.js: ${process.version} | pnpm: ${pnpmVersion}`);

  // 2. Optional clean
  if (clean) {
    console.log('[package-desktop] Cleaning existing desktop build artifacts...');
    safeCleanDir(deployDir);
    safeCleanDir(releaseDir);
    safeCleanDir(path.join(desktopDir, 'dist'));
  }

  // 3. Optional pnpm install
  if (skipInstall) {
    console.log('[package-desktop] Skipping pnpm install (--skip-install).');
  } else {
    console.log('[package-desktop] Installing dependencies (pnpm install)...');
    runPnpm(['install']);
  }

  // 4. Clean broken links in pnpm store
  const pnpmStoreNodeModules = path.join(monorepoRoot, 'node_modules', '.pnpm', 'node_modules');
  const removedLinks = removeBrokenLinks(pnpmStoreNodeModules);
  if (removedLinks > 0) {
    console.log(`[package-desktop] Removed ${removedLinks} broken link(s) from pnpm store.`);
  }

  // 5. Optional pnpm build
  if (skipBuild) {
    console.log('[package-desktop] Skipping root build (--skip-build).');
  } else {
    console.log('[package-desktop] Building workspace packages (pnpm build)...');
    runPnpm(['build']);
    if (!fs.existsSync(webDistIndex)) {
      throw new Error(`Web build artifact missing: ${webDistIndex}`);
    }
  }

  // 6. Execute @harni/desktop dist
  const forwardedArgs = [
    platformFlag,
    ...archFlags,
    ...(dirOnly ? ['--dir'] : []),
    ...(rebuildPty ? ['--rebuild-pty'] : []),
    ...extraArgs,
  ];
  console.log(`[package-desktop] Running @harni/desktop dist (${forwardedArgs.join(' ')})...`);
  runPnpm(['--filter', '@harni/desktop', 'dist', '--', ...forwardedArgs]);

  // 7. Inspect release artifacts
  if (dirOnly) {
    const entries = fs.existsSync(releaseDir) ? fs.readdirSync(releaseDir) : [];
    if (entries.length === 0) {
      throw new Error(`No unpacked output generated in ${releaseDir}`);
    }
    console.log(`[package-desktop] Unpacked directory ready in ${releaseDir}: ${entries.join(', ')}`);
    return;
  }

  const installers = collectInstallers(releaseDir);
  if (installers.length === 0) {
    throw new Error(`No desktop installer artifacts found in ${releaseDir}`);
  }

  const resolvedOutputDir = outputDir ? path.resolve(monorepoRoot, outputDir) : null;
  if (resolvedOutputDir) {
    fs.mkdirSync(resolvedOutputDir, { recursive: true });
  }

  console.log('\n========================================================');
  console.log('                  BUILD SUCCESS                         ');
  console.log('========================================================');

  for (const filePath of installers) {
    const stat = fs.statSync(filePath);
    const sizeMB = (stat.size / (1024 * 1024)).toFixed(2);
    const sha256 = computeSha256(filePath);
    const fileName = path.basename(filePath);

    console.log(`File   : ${fileName}`);
    console.log(`Size   : ${sizeMB} MB (${stat.size} bytes)`);
    console.log(`Path   : ${filePath}`);
    console.log(`SHA256 : ${sha256}`);
    console.log('--------------------------------------------------------');

    if (resolvedOutputDir) {
      const destPath = path.join(resolvedOutputDir, fileName);
      fs.copyFileSync(filePath, destPath);
      console.log(`[package-desktop] Copied artifact to ${destPath}`);
    }
  }

  const elapsedSec = ((Date.now() - startTime) / 1000).toFixed(1);
  console.log(`[package-desktop] Completed in ${elapsedSec}s.`);
}

try {
  main();
} catch (err) {
  console.error(`[package-desktop] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
