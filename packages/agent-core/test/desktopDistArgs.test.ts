import { describe, it, expect } from 'vitest';
import {
  resolvePlatformFlag,
  parseDistArgs,
  buildElectronBuilderArgs,
} from '../../../apps/desktop/scripts/distArgs.mjs';

describe('desktop distArgs', () => {
  describe('resolvePlatformFlag', () => {
    it('auto-detects platform flag from hostPlatform when explicitPlatform is omitted', () => {
      expect(resolvePlatformFlag(undefined, 'win32')).toBe('--win');
      expect(resolvePlatformFlag(null, 'darwin')).toBe('--mac');
      expect(resolvePlatformFlag('', 'linux')).toBe('--linux');
    });

    it('uses explicit platform overrides regardless of hostPlatform', () => {
      expect(resolvePlatformFlag('win', 'linux')).toBe('--win');
      expect(resolvePlatformFlag('--win', 'darwin')).toBe('--win');
      expect(resolvePlatformFlag('mac', 'win32')).toBe('--mac');
      expect(resolvePlatformFlag('--mac', 'linux')).toBe('--mac');
      expect(resolvePlatformFlag('darwin', 'win32')).toBe('--mac');
      expect(resolvePlatformFlag('linux', 'darwin')).toBe('--linux');
      expect(resolvePlatformFlag('--linux', 'win32')).toBe('--linux');
    });

    it('throws clear errors on unknown host or explicit platforms', () => {
      expect(() => resolvePlatformFlag(undefined, 'freebsd')).toThrow(/Unsupported host platform/i);
      expect(() => resolvePlatformFlag('solaris', 'linux')).toThrow(/Unsupported target platform/i);
    });
  });

  describe('parseDistArgs', () => {
    it('auto-detects host OS when no platform flag is passed', () => {
      expect(parseDistArgs([], 'win32')).toEqual({
        platformFlag: '--win',
        archFlags: [],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });

      expect(parseDistArgs([], 'darwin')).toEqual({
        platformFlag: '--mac',
        archFlags: [],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });

      expect(parseDistArgs([], 'linux')).toEqual({
        platformFlag: '--linux',
        archFlags: [],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });
    });

    it('parses explicit platform flags and --platform= overrides', () => {
      expect(parseDistArgs(['--mac', '--arm64'], 'win32')).toEqual({
        platformFlag: '--mac',
        archFlags: ['--arm64'],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });

      expect(parseDistArgs(['--platform=linux', '--x64'], 'darwin')).toEqual({
        platformFlag: '--linux',
        archFlags: ['--x64'],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });

      expect(parseDistArgs(['--platform', 'win', '--x64'], 'linux')).toEqual({
        platformFlag: '--win',
        archFlags: ['--x64'],
        dirOnly: false,
        rebuildPty: false,
        extraArgs: [],
      });
    });

    it('parses --dir, --rebuild-pty, deduplicates arch flags, and preserves passthrough args', () => {
      const parsed = parseDistArgs(
        [
          '--',
          '--mac',
          '--arm64',
          '--x64',
          '--arm64',
          '--universal',
          '--dir',
          '--rebuild-pty',
          '--publish=never',
        ],
        'linux'
      );

      expect(parsed).toEqual({
        platformFlag: '--mac',
        archFlags: ['--arm64', '--x64', '--universal'],
        dirOnly: true,
        rebuildPty: true,
        extraArgs: ['--publish=never'],
      });
    });

    it('throws on invalid or conflicting platform arguments', () => {
      expect(() => parseDistArgs(['--platform='], 'linux')).toThrow(/Missing value/i);
      expect(() => parseDistArgs(['--platform'], 'linux')).toThrow(/Missing value/i);
      expect(() => parseDistArgs(['--platform=unknown'], 'linux')).toThrow(
        /Unsupported target platform/i
      );
      expect(() => parseDistArgs(['--win', '--mac'], 'linux')).toThrow(/Conflicting platform flags/i);
    });
  });

  describe('buildElectronBuilderArgs', () => {
    it('assembles full electron-builder argument list', () => {
      const args = buildElectronBuilderArgs({
        platformFlag: '--mac',
        archFlags: ['--arm64', '--x64'],
        dirOnly: true,
        releaseDir: '/tmp/harni/release',
        electronVersion: '37.2.0',
        extraArgs: ['--publish=never'],
      });

      expect(args).toEqual([
        '--mac',
        '--arm64',
        '--x64',
        '--dir',
        '-c.directories.output=/tmp/harni/release',
        '-c.electronVersion=37.2.0',
        '--publish=never',
      ]);
    });

    it('omits optional flags when not specified', () => {
      const args = buildElectronBuilderArgs({
        platformFlag: '--linux',
      });

      expect(args).toEqual(['--linux']);
    });

    it('throws when platformFlag is missing', () => {
      expect(() => buildElectronBuilderArgs({ platformFlag: '' })).toThrow(/platformFlag/i);
    });
  });
});
