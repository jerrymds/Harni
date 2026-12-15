const EXPLICIT_PLATFORM_MAP = {
  win: '--win',
  '--win': '--win',
  win32: '--win',
  windows: '--win',
  mac: '--mac',
  '--mac': '--mac',
  darwin: '--mac',
  macos: '--mac',
  linux: '--linux',
  '--linux': '--linux',
};

const HOST_PLATFORM_MAP = {
  win32: '--win',
  darwin: '--mac',
  linux: '--linux',
};

const ARCH_FLAGS = new Set(['--x64', '--arm64', '--universal']);

/**
 * Resolves the electron-builder platform flag (`--win`, `--mac`, or `--linux`)
 * from an explicit target platform or the current host `process.platform`.
 *
 * @param {string | null | undefined} explicitPlatform
 * @param {string} [hostPlatform]
 * @returns {'--win' | '--mac' | '--linux'}
 */
export function resolvePlatformFlag(explicitPlatform, hostPlatform = process.platform) {
  if (explicitPlatform !== undefined && explicitPlatform !== null && String(explicitPlatform).trim() !== '') {
    const normalized = String(explicitPlatform).trim().toLowerCase();
    const mapped = EXPLICIT_PLATFORM_MAP[normalized];
    if (!mapped) {
      throw new Error(
        `Unsupported target platform "${explicitPlatform}". Expected one of: win, mac, linux.`
      );
    }
    return mapped;
  }

  const normalizedHost = String(hostPlatform || '').trim().toLowerCase();
  const hostMapped = HOST_PLATFORM_MAP[normalizedHost];
  if (!hostMapped) {
    throw new Error(
      `Unsupported host platform "${hostPlatform}". Please specify --win, --mac, or --linux explicitly.`
    );
  }
  return hostMapped;
}

/**
 * Parses CLI arguments for `apps/desktop/scripts/dist.mjs`.
 *
 * @param {string[]} [argv]
 * @param {string} [hostPlatform]
 * @returns {{
 *   platformFlag: '--win' | '--mac' | '--linux',
 *   archFlags: string[],
 *   dirOnly: boolean,
 *   rebuildPty: boolean,
 *   extraArgs: string[],
 * }}
 */
export function parseDistArgs(argv = [], hostPlatform = process.platform) {
  const args = Array.isArray(argv) ? argv : [];
  let explicitPlatformFlag = null;
  const archFlags = [];
  const seenArch = new Set();
  let dirOnly = false;
  let rebuildPty = false;
  const extraArgs = [];

  const setPlatform = (candidateRaw) => {
    const resolved = resolvePlatformFlag(candidateRaw, hostPlatform);
    if (explicitPlatformFlag && explicitPlatformFlag !== resolved) {
      throw new Error(
        `Conflicting platform flags specified: "${explicitPlatformFlag}" and "${resolved}".`
      );
    }
    explicitPlatformFlag = resolved;
  };

  for (let i = 0; i < args.length; i++) {
    const token = String(args[i]);
    if (token === '--') {
      continue;
    }

    if (token === '--win' || token === '--mac' || token === '--linux') {
      setPlatform(token);
      continue;
    }

    if (token.startsWith('--platform=')) {
      const value = token.slice('--platform='.length);
      if (!value.trim()) {
        throw new Error('Missing value for "--platform=". Expected win, mac, or linux.');
      }
      setPlatform(value);
      continue;
    }

    if (token === '--platform') {
      const next = args[i + 1];
      if (!next || String(next).startsWith('-')) {
        throw new Error('Missing value for "--platform". Expected win, mac, or linux.');
      }
      setPlatform(String(next));
      i++;
      continue;
    }

    if (ARCH_FLAGS.has(token)) {
      if (!seenArch.has(token)) {
        seenArch.add(token);
        archFlags.push(token);
      }
      continue;
    }

    if (token === '--dir') {
      dirOnly = true;
      continue;
    }

    if (token === '--rebuild-pty') {
      rebuildPty = true;
      continue;
    }

    extraArgs.push(token);
  }

  const platformFlag = resolvePlatformFlag(explicitPlatformFlag, hostPlatform);

  return {
    platformFlag,
    archFlags,
    dirOnly,
    rebuildPty,
    extraArgs,
  };
}

/**
 * Builds the argument list passed to `electron-builder`.
 *
 * @param {{
 *   platformFlag: string,
 *   archFlags?: string[],
 *   dirOnly?: boolean,
 *   releaseDir?: string | null,
 *   electronVersion?: string | null,
 *   extraArgs?: string[],
 * }} options
 * @returns {string[]}
 */
export function buildElectronBuilderArgs(options = {}) {
  const {
    platformFlag,
    archFlags = [],
    dirOnly = false,
    releaseDir,
    electronVersion,
    extraArgs = [],
  } = options;

  if (!platformFlag || typeof platformFlag !== 'string') {
    throw new Error('buildElectronBuilderArgs requires a valid platformFlag.');
  }

  const args = [platformFlag];

  for (const arch of archFlags) {
    if (arch) args.push(arch);
  }

  if (dirOnly) {
    args.push('--dir');
  }

  if (releaseDir) {
    args.push(`-c.directories.output=${releaseDir}`);
  }

  if (electronVersion) {
    args.push(`-c.electronVersion=${electronVersion}`);
  }

  for (const extra of extraArgs) {
    if (extra) args.push(extra);
  }

  return args;
}
