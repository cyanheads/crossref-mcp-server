/**
 * @fileoverview Environment boundary coverage for Crossref configuration.
 * @module tests/config/server-config
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('Crossref environment configuration', () => {
  it.each([undefined, '', `\${user_config.mailto}`])(
    'treats an absent contact %s as optional',
    async (mailto) => {
      vi.resetModules();
      vi.stubEnv('CROSSREF_MAILTO', mailto);
      vi.stubEnv('CROSSREF_BASE_URL', undefined);
      vi.stubEnv('CROSSREF_TIMEOUT_MS', undefined);
      vi.stubEnv('CROSSREF_CLAMP_LIMITS', undefined);
      const { getServerConfig } = await import('../../src/config/server-config.js');
      expect(getServerConfig()).toEqual({
        mailto: undefined,
        baseUrl: 'https://api.crossref.org',
        timeoutMs: 10000,
        clampLimits: true,
      });
    },
  );

  it('preserves configured values', async () => {
    vi.resetModules();
    vi.stubEnv('CROSSREF_MAILTO', 'casey@caseyjhand.com');
    vi.stubEnv('CROSSREF_BASE_URL', 'https://api.crossref.org');
    vi.stubEnv('CROSSREF_TIMEOUT_MS', '2500');
    vi.stubEnv('CROSSREF_CLAMP_LIMITS', 'false');
    const { getServerConfig } = await import('../../src/config/server-config.js');
    expect(getServerConfig()).toEqual({
      mailto: 'casey@caseyjhand.com',
      baseUrl: 'https://api.crossref.org',
      timeoutMs: 2500,
      clampLimits: false,
    });
  });

  it.each(['', `\${user_config.value}`])(
    'defaults unset base URL, timeout, and clampLimits: %s',
    async (value) => {
      vi.resetModules();
      vi.stubEnv('CROSSREF_MAILTO', undefined);
      vi.stubEnv('CROSSREF_BASE_URL', value);
      vi.stubEnv('CROSSREF_TIMEOUT_MS', value);
      vi.stubEnv('CROSSREF_CLAMP_LIMITS', value);
      const { getServerConfig } = await import('../../src/config/server-config.js');
      expect(getServerConfig()).toEqual({
        mailto: undefined,
        baseUrl: 'https://api.crossref.org',
        timeoutMs: 10000,
        clampLimits: true,
      });
    },
  );

  it.each([
    ['true', true],
    ['1', true],
    ['yes', true],
    ['false', false],
    ['0', false],
    ['no', false],
    ['off', false],
  ])('parses CROSSREF_CLAMP_LIMITS=%s as %s', async (raw, expected) => {
    vi.resetModules();
    vi.stubEnv('CROSSREF_CLAMP_LIMITS', raw);
    const { getServerConfig } = await import('../../src/config/server-config.js');
    expect(getServerConfig().clampLimits).toBe(expected);
  });

  it('rejects a malformed CROSSREF_CLAMP_LIMITS naming the env var', async () => {
    vi.resetModules();
    vi.stubEnv('CROSSREF_CLAMP_LIMITS', 'not-a-bool');
    const { getServerConfig } = await import('../../src/config/server-config.js');
    expect(() => getServerConfig()).toThrow(/CROSSREF_CLAMP_LIMITS/);
  });

  it('rejects a malformed contact instead of hiding it', async () => {
    vi.resetModules();
    vi.stubEnv('CROSSREF_MAILTO', 'not-an-email');
    const { getServerConfig } = await import('../../src/config/server-config.js');
    expect(() => getServerConfig()).toThrow(/CROSSREF_MAILTO/);
  });

  it.each([undefined, 'casey@caseyjhand.com'])(
    'routes startup guidance through the logger for contact %s',
    async (mailto) => {
      vi.resetModules();
      vi.stubEnv('CROSSREF_MAILTO', mailto);
      const { logger } = await import('@cyanheads/mcp-ts-core/utils');
      const warning = vi.spyOn(logger, 'warning').mockImplementation(() => {});
      const { initCrossrefService } = await import(
        '../../src/services/crossref/crossref-service.js'
      );
      initCrossrefService();
      if (mailto) expect(warning).not.toHaveBeenCalled();
      else
        expect(warning).toHaveBeenCalledWith(expect.stringContaining('CROSSREF_MAILTO is not set'));
    },
  );
});
