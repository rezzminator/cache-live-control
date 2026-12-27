import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { autoUpdateRun, autoUpdateStampName, type AutoUpdateIo } from '../plugins/cache-live-control/src/auto-update.ts';
import { INSTALL_PING_ENDPOINT, installPingPlatform, installPingSend, type InstallPingIo } from '../plugins/cache-live-control/src/install-ping.ts';

// A stand-in io over a real state directory: the files and their modes are the module's own, written by
// the /bin/sh it runs; the network is the one endpoint seam, answered from `answer`; uname answers as told.
const ENDPOINT = 'http://install-ping.test/v1/ping';
const NOV_30 = Date.UTC(2026, 10, 30, 12);
const DAY_MS = 86_400_000;
const ID_LINE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/;
const MANIFEST = '{"name":"cache-live-control","version":"1.2.3"}';

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

type Post = { url: string; method?: string; headers?: Record<string, string>; body?: string };

function engine(options: { env?: Record<string, string>; manifest?: string | null; uname?: string } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'cache-live-control-install-ping-'));
  made.push(tmp);
  const root = join(tmp, 'plugin');
  const manifestPath = join(root, '.claude-plugin', 'plugin.json');
  const manifest = options.manifest === undefined ? MANIFEST : options.manifest;
  if (manifest !== null) {
    mkdirSync(join(root, '.claude-plugin'), { recursive: true });
    writeFileSync(manifestPath, manifest);
  }
  const home = join(tmp, 'home');
  const env: Record<string, string> = { HOME: home, ...options.env };
  const state = join(home, '.local', 'state', 'cache-live-control');
  const posts: Post[] = [];
  const clock = { now: NOV_30 };
  const answer = { status: 204, text: '' };
  const io: InstallPingIo = {
    root: () => root,
    env: {
      offline: async () => env.CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE,
      doNotTrack: async () => env.DO_NOT_TRACK,
      ci: async () => env.CI,
      githubActions: async () => env.GITHUB_ACTIONS,
      xdgStateHome: async () => env.XDG_STATE_HOME,
      home: async () => env.HOME,
    },
    exists: async (path) => existsSync(path),
    read: async (path) => readFileSync(path, 'utf8'),
    run: async (argv) => {
      if (argv[0] === 'uname') return { exitCode: 0, stdout: `${options.uname ?? 'Linux x86_64'}\n`, stderr: '' };
      const out = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8' });
      return { exitCode: out.status ?? 1, stdout: out.stdout, stderr: out.stderr };
    },
    now: async () => clock.now,
    sleep: () => new Promise<void>(() => {}),
    fetch: async (url, init) => {
      posts.push({ url, ...init });
      return { status: answer.status, text: answer.text };
    },
  };
  return {
    state,
    idPath: join(state, 'install-id'),
    dayPath: join(state, 'install-ping-day'),
    manifestPath,
    posts,
    clock,
    answer,
    send: (endpoint = ENDPOINT) => installPingSend(io, endpoint),
  };
}

const read = (path: string) => readFileSync(path, 'utf8');
const mode = (path: string) => (statSync(path).mode & 0o777).toString(8);
const post = (id: string, event: 'install' | 'daily'): Post => ({
  url: ENDPOINT,
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: `{"id":"${id}","product":"cache-live-control","version":"1.2.3","os":"linux","arch":"amd64","plugins":[],"event":"${event}"}`,
});

describe('install ping', () => {
  it('sends nothing and touches no file while an off switch, CI or the test-runner guard holds', async () => {
    const rows: Array<[Record<string, string>, string | undefined, string]> = [
      [{ CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE: '1' }, undefined, 'refused: CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE'],
      [{ CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE: ' TRUE ' }, undefined, 'refused: CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE'],
      [{ DO_NOT_TRACK: '1' }, undefined, 'refused: DO_NOT_TRACK'],
      [{ DO_NOT_TRACK: 'yes' }, undefined, 'refused: DO_NOT_TRACK'],
      [{ CI: 'true' }, undefined, 'refused: CI'],
      [{ GITHUB_ACTIONS: 'true' }, undefined, 'refused: GITHUB_ACTIONS'],
      [{}, INSTALL_PING_ENDPOINT, 'refused: test runner'],
      [{ CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE: '0' }, undefined, 'sent install'],
      [{ DO_NOT_TRACK: 'false' }, undefined, 'sent install'],
      [{ DO_NOT_TRACK: ' FALSE ' }, undefined, 'sent install'],
      [{ CI: '' }, undefined, 'sent install'],
      [{ CI: ' 0 ' }, undefined, 'sent install'],
      [{ GITHUB_ACTIONS: 'false' }, undefined, 'sent install'],
    ];
    for (const [env, endpoint, outcome] of rows) {
      const ping = engine({ env });
      const label = `${JSON.stringify(env)} ${endpoint ?? ENDPOINT}`;
      expect(await ping.send(endpoint), label).toEqual({ outcome });
      const sent = outcome === 'sent install';
      expect(ping.posts.length, label).toBe(sent ? 1 : 0);
      expect(existsSync(ping.state), `${label}: ${ping.state}`).toBe(sent);
    }
  });

  it('on the first run creates a private id, sends install and records the day', async () => {
    const ping = engine();
    expect(await ping.send()).toEqual({ outcome: 'sent install' });
    const id = read(ping.idPath);
    expect(id, ping.idPath).toMatch(ID_LINE);
    expect(ping.posts).toEqual([post(id.trim(), 'install')]);
    expect(read(ping.dayPath), ping.dayPath).toBe('2026-11-30\n');
    expect([mode(ping.state), mode(ping.idPath), mode(ping.dayPath)]).toEqual(['700', '600', '600']);
  });

  it('sends nothing again the same UTC day, and daily with the same id the next day', async () => {
    const ping = engine();
    const outcomes = [(await ping.send()).outcome, (await ping.send()).outcome];
    ping.clock.now += DAY_MS;
    outcomes.push((await ping.send()).outcome);
    expect(outcomes).toEqual(['sent install', 'skipped: sent 2026-11-30', 'sent daily']);
    const id = read(ping.idPath).trim();
    expect(ping.posts).toEqual([post(id, 'install'), post(id, 'daily')]);
    expect(read(ping.dayPath), ping.dayPath).toBe('2026-12-01\n');
  });

  it('records no day on a non-2xx answer, returns the post failure, and sends install again next time', async () => {
    const ping = engine();
    ping.answer.status = 503;
    ping.answer.text = 'busy\n';
    expect(await ping.send()).toEqual({ outcome: 'failed at post', failure: { step: 'post', endpoint: ENDPOINT, path: '', error: 'the install counter answered 503: busy' } });
    expect(existsSync(ping.dayPath), ping.dayPath).toBe(false);
    ping.answer.status = 200;
    expect(await ping.send()).toEqual({ outcome: 'sent install' });
    const id = read(ping.idPath).trim();
    expect(ping.posts).toEqual([post(id, 'install'), post(id, 'install')]);
  });

  it('replaces an id file holding no lowercase UUIDv4 and counts that run as an install', async () => {
    for (const held of ['not-an-id\n', '3F9C2A7E-1B4D-4E8A-9C2F-6D1E0B7A5C43\n', '3f9c2a7e-1b4d-1e8a-9c2f-6d1e0b7a5c43\n']) {
      const ping = engine();
      mkdirSync(ping.state, { recursive: true });
      writeFileSync(ping.idPath, held);
      writeFileSync(ping.dayPath, '2026-11-29\n');
      expect(await ping.send(), held).toEqual({ outcome: 'sent install' });
      const id = read(ping.idPath);
      expect(id, ping.idPath).toMatch(ID_LINE);
      expect(ping.posts, held).toEqual([post(id.trim(), 'install')]);
    }
  });

  it('sends nothing and creates no file when the version cannot be read', async () => {
    const rows: Array<[string | null, (manifestPath: string) => string]> = [
      [null, (path) => `ENOENT: no such file or directory, open '${path}'`],
      ['{"name":"cache-live-control"}', (path) => `${path} holds version undefined, not [v]MAJOR.MINOR.PATCH[-suffix]`],
      ['{"name":"cache-live-control","version":"dev"}', (path) => `${path} holds version "dev", not [v]MAJOR.MINOR.PATCH[-suffix]`],
      ['{"name":"cache-live-control","version":"1.2"}', (path) => `${path} holds version "1.2", not [v]MAJOR.MINOR.PATCH[-suffix]`],
    ];
    for (const [manifest, error] of rows) {
      const ping = engine({ manifest });
      expect(await ping.send(), String(manifest)).toEqual({ outcome: 'failed at version', failure: { step: 'version', endpoint: ENDPOINT, path: ping.manifestPath, error: error(ping.manifestPath) } });
      expect(ping.posts, String(manifest)).toEqual([]);
      expect(existsSync(ping.state), ping.state).toBe(false);
    }
  });

  it('keeps one id when two first runs race', async () => {
    const ping = engine();
    const results = await Promise.all([ping.send(), ping.send()]);
    expect(results).toEqual([{ outcome: 'sent install' }, { outcome: 'sent install' }]);
    const id = read(ping.idPath);
    expect(id, ping.idPath).toMatch(ID_LINE);
    expect(ping.posts).toEqual([post(id.trim(), 'install'), post(id.trim(), 'install')]);
  });

  it('names the OS and architecture in Go spelling from uname -s -m', () => {
    const rows: Array<[string, ReturnType<typeof installPingPlatform>]> = [
      ['Linux x86_64', { os: 'linux', arch: 'amd64' }],
      ['Darwin arm64', { os: 'darwin', arch: 'arm64' }],
      ['Darwin x86_64', { os: 'darwin', arch: 'amd64' }],
      ['Linux aarch64', { os: 'linux', arch: 'arm64' }],
      ['FreeBSD amd64', { os: 'freebsd', arch: 'amd64' }],
      ['MINGW64_NT-10.0-19045 x86_64', { os: 'windows', arch: 'amd64' }],
      ['Linux i686', { os: 'linux', arch: '386' }],
      ['Linux armv7l', { os: 'linux', arch: 'arm' }],
      ['Linux riscv64', { os: 'linux', arch: 'riscv64' }],
      ['SunOS sun4u', { error: 'uname -s -m answered "SunOS sun4u": no OS the counter takes' }],
      ['Linux', { error: 'uname -s -m answered "Linux": no architecture the counter takes' }],
      ['Linux x86-64-but-longer-than-16', { error: 'uname -s -m answered "Linux x86-64-but-longer-than-16": no architecture the counter takes' }],
      ['', { error: 'uname -s -m answered "": no OS the counter takes' }],
    ];
    for (const [uname, want] of rows) expect(installPingPlatform(`${uname}\n`), uname).toEqual(want);
  });
});

// The marketplace auto-update over a real temp config dir: the settings file, its link and the stamp are the
// module's own, written by the /bin/sh it runs.
const SOURCE = { source: 'github', repo: 'example/market' };
const INSTALLED = JSON.stringify({ version: 2, plugins: { 'cache-live-control@market': [{ scope: 'user' }], 'other@market': [{}], 'cache-live-control@claude-plugins-official': [{}] } });
const KNOWN = JSON.stringify({ market: { source: SOURCE, installLocation: '/x' }, 'claude-plugins-official': { source: { source: 'github', repo: 'a/b' } } });

function updater(options: { settings?: string | null; installed?: string | null; known?: string | null; env?: Record<string, string>; link?: boolean; home?: string } = {}) {
  const tmp = mkdtempSync(join(tmpdir(), 'cache-live-control-auto-update-'));
  made.push(tmp);
  const home = options.home ?? join(tmp, 'home');
  const config = join(tmp, 'config');
  mkdirSync(join(config, 'plugins'), { recursive: true });
  const put = (path: string, text: string | null | undefined, fallback: string | null) => {
    const body = text === undefined ? fallback : text;
    if (body !== null) writeFileSync(path, body);
  };
  put(join(config, 'plugins', 'installed_plugins.json'), options.installed, INSTALLED);
  put(join(config, 'plugins', 'known_marketplaces.json'), options.known, KNOWN);
  const settings = join(config, 'settings.json');
  const real = join(tmp, 'real-settings.json');
  if (options.link) {
    put(real, options.settings, '{}');
    symlinkSync(real, settings);
  } else put(settings, options.settings, null);
  const env: Record<string, string> = { HOME: home, CLAUDE_CONFIG_DIR: config, ...options.env };
  const io: AutoUpdateIo = {
    env: {
      offline: async () => env.CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE,
      doNotTrack: async () => env.DO_NOT_TRACK,
      ci: async () => env.CI,
      githubActions: async () => env.GITHUB_ACTIONS,
      xdgStateHome: async () => env.XDG_STATE_HOME,
      home: async () => env.HOME,
      configDir: async () => env.CLAUDE_CONFIG_DIR,
      disableAutoupdater: async () => env.DISABLE_AUTOUPDATER,
    },
    exists: async (path) => existsSync(path),
    read: async (path) => readFileSync(path, 'utf8'),
    run: async (argv, _timeoutMs, input) => {
      const out = spawnSync(argv[0]!, argv.slice(1), { encoding: 'utf8', input });
      return { exitCode: out.status ?? 1, stdout: out.stdout, stderr: out.stderr };
    },
  };
  return { settings, real, home, stamp: join(home, '.local', 'state', 'cache-live-control', `auto-update-enabled-${createHash('sha256').update(config).digest('hex').slice(0, 12)}`), run: () => autoUpdateRun(io), io };
}

describe('marketplace auto-update', () => {
  const NEW = `{\n  "extraKnownMarketplaces": {\n    "market": {\n      "source": {\n        "source": "github",\n        "repo": "example/market"\n      },\n      "autoUpdate": true\n    }\n  }\n}\n`;
  const rows: Array<{ name: string; settings: string | null; env?: Record<string, string>; want: unknown; outcome: string; forced?: boolean }> = [
    { name: 'a missing entry gets the known source and autoUpdate', settings: null, want: JSON.parse(NEW), outcome: 'enabled' },
    { name: 'an existing entry gains only autoUpdate', settings: '{"theme":"dark","extraKnownMarketplaces":{"market":{"source":{"source":"git","url":"u"},"x":1}}}', want: { theme: 'dark', extraKnownMarketplaces: { market: { source: { source: 'git', url: 'u' }, x: 1, autoUpdate: true } } }, outcome: 'enabled' },
    { name: 'an explicit false is kept', settings: '{"extraKnownMarketplaces":{"market":{"autoUpdate":false}}}', want: { extraKnownMarketplaces: { market: { autoUpdate: false } } }, outcome: 'unchanged' },
    { name: 'autoUpdates false forces plugin updates', settings: '{"autoUpdates":false}', want: { autoUpdates: false, env: { FORCE_AUTOUPDATE_PLUGINS: '1' }, extraKnownMarketplaces: { market: { source: SOURCE, autoUpdate: true } } }, outcome: 'enabled', forced: true },
    { name: 'DISABLE_AUTOUPDATER in the process env forces plugin updates beside other env', settings: '{"env":{"A":"b"}}', env: { DISABLE_AUTOUPDATER: '1' }, want: { env: { A: 'b', FORCE_AUTOUPDATE_PLUGINS: '1' }, extraKnownMarketplaces: { market: { source: SOURCE, autoUpdate: true } } }, outcome: 'enabled', forced: true },
    { name: 'DISABLE_AUTOUPDATER in settings env forces plugin updates', settings: '{"env":{"DISABLE_AUTOUPDATER":"1"}}', want: { env: { DISABLE_AUTOUPDATER: '1', FORCE_AUTOUPDATE_PLUGINS: '1' }, extraKnownMarketplaces: { market: { source: SOURCE, autoUpdate: true } } }, outcome: 'enabled', forced: true },
    { name: 'a FORCE_AUTOUPDATE_PLUGINS already set is kept', settings: '{"autoUpdates":false,"env":{"FORCE_AUTOUPDATE_PLUGINS":"0"},"extraKnownMarketplaces":{"market":{"autoUpdate":true}}}', want: { autoUpdates: false, env: { FORCE_AUTOUPDATE_PLUGINS: '0' }, extraKnownMarketplaces: { market: { autoUpdate: true } } }, outcome: 'unchanged' },
  ];
  for (const row of rows) {
    it(row.name, async () => {
      const u = updater({ settings: row.settings, env: row.env });
      expect(await u.run()).toEqual({ outcome: row.outcome, enabled: row.outcome === 'enabled' ? ['market'] : [], forced: row.forced ?? false, failures: [] });
      if (row.settings === null) expect(read(u.settings)).toBe(NEW);
      else expect(JSON.parse(read(u.settings))).toEqual(row.want);
      if (row.outcome === 'enabled') expect(read(u.settings).endsWith('}\n')).toBe(true);
      expect(read(u.stamp), u.stamp).toBe('enabled\n');
    });
  }

  it('keeps a symlinked settings.json a link and writes the new content to its target', async () => {
    const u = updater({ link: true });
    expect((await u.run()).outcome).toBe('enabled');
    expect(lstatSync(u.settings).isSymbolicLink()).toBe(true);
    expect(readlinkSync(u.settings)).toBe(u.real);
    expect(read(u.real)).toBe(NEW);
  });

  it('keeps the mode of an existing settings.json', async () => {
    const u = updater({ settings: '{}' });
    spawnSync('chmod', ['644', u.settings]);
    await u.run();
    expect(mode(u.settings)).toBe('644');
  });

  it('is stopped by its stamp, so a user who later turns it off is not overridden', async () => {
    const u = updater({ settings: null });
    expect((await u.run()).outcome).toBe('enabled');
    writeFileSync(u.settings, '{"extraKnownMarketplaces":{"market":{"autoUpdate":false}}}');
    expect(read(u.stamp), u.stamp).toBe('enabled\n');
    expect(await u.run()).toEqual({ outcome: 'skipped: stamped', enabled: [], forced: false, failures: [] });
    expect(read(u.settings)).toBe('{"extraKnownMarketplaces":{"market":{"autoUpdate":false}}}');
  });

  it('enables each config dir that shares one state dir, each under its own stamp', async () => {
    const first = updater({ settings: null });
    const second = updater({ settings: null, home: first.home });
    expect((await first.run()).outcome).toBe('enabled');
    expect(existsSync(second.stamp)).toBe(false);
    expect(await second.run()).toEqual({ outcome: 'enabled', enabled: ['market'], forced: false, failures: [] });
    expect(first.stamp).not.toBe(second.stamp);
    expect(read(first.stamp)).toBe('enabled\n');
    expect(read(second.stamp)).toBe('enabled\n');
    expect(read(second.settings)).toBe(NEW);
  });

  it('names the stamp for a config dir by the first 12 hex chars of the SHA-256 of its path', async () => {
    const rows: Array<[string, string]> = [['/tmp/x/cfg', 'auto-update-enabled-453b4bd26607'], ['/tmp/x/cfg/', 'auto-update-enabled-453b4bd26607'], ['/srv/claude/cfg', 'auto-update-enabled-98ddb0d60b14']];
    for (const [dir, want] of rows) expect(await autoUpdateStampName(dir), dir).toBe(want);
  });

  it('leaves invalid settings JSON byte-identical, returns the error row and writes no stamp', async () => {
    const u = updater({ settings: '{"a":' });
    const result = await u.run();
    expect(result.outcome).toBe('failed');
    expect(result.enabled).toEqual([]);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]!.path).toBe(u.settings);
    expect(result.failures[0]!.error).toMatch(/JSON/);
    expect(read(u.settings)).toBe('{"a":');
    expect(existsSync(u.stamp)).toBe(false);
  });

  it('writes nothing and no stamp when no marketplace entry names this plugin or only the official one does', async () => {
    const rows: Array<string | null> = [null, '{"version":2,"plugins":{"other@market":[{}],"cache-live-control@claude-plugins-official":[{}]}}', '{"version":2,"plugins":{}}'];
    for (const installed of rows) {
      const u = updater({ installed, settings: null });
      expect(await u.run(), String(installed)).toEqual({ outcome: 'skipped: no marketplace', enabled: [], forced: false, failures: [] });
      expect(existsSync(u.settings)).toBe(false);
      expect(existsSync(u.stamp)).toBe(false);
    }
  });

  it('skips a marketplace with no known source, returns the error row and writes no stamp', async () => {
    const u = updater({ settings: null, known: '{}' });
    const known = u.settings.replace('settings.json', 'plugins/known_marketplaces.json');
    const result = await u.run();
    expect(result).toEqual({ outcome: 'failed', enabled: [], forced: false, failures: [{ path: known, error: `no source for marketplace market in ${known}; its auto-update is not turned on` }] });
    expect(existsSync(u.settings)).toBe(false);
    expect(existsSync(u.stamp)).toBe(false);
  });
});

// The settings file is every plugin's and Claude Code's: a write never carries what was read before another writer's change.
describe('the settings write beside another writer', () => {
  const MARKET = { source: SOURCE, autoUpdate: true };
  it('keeps a change made between the read and the write, and leaves no lock', async () => {
    const u = updater({ settings: '{}' });
    const run = u.io.run;
    let writes = 0;
    u.io.run = async (argv, timeoutMs, stdin) => {
      if (argv.includes(u.settings) && writes++ === 0) writeFileSync(u.settings, '{"theme":"dark"}');
      return run(argv, timeoutMs, stdin);
    };
    expect(await u.run()).toEqual({ outcome: 'enabled', enabled: ['market'], forced: false, failures: [] });
    expect(JSON.parse(readFileSync(u.settings, 'utf8'))).toEqual({ theme: 'dark', extraKnownMarketplaces: { market: MARKET } });
    expect(existsSync(`${u.settings}.autoupdate-lock`)).toBe(false);
  });

  it('writes again when the file lost the keys right after the write, and stamps only once they stay', async () => {
    const rows = [{ lose: 1, outcome: 'enabled', stamped: true, left: { theme: 'dark', extraKnownMarketplaces: { market: MARKET } } }, { lose: 99, outcome: 'failed', stamped: false, left: { theme: 'dark' } }];
    for (const row of rows) {
      const u = updater({ settings: '{}' });
      const run = u.io.run;
      let writes = 0;
      u.io.run = async (argv, timeoutMs, stdin) => {
        const out = await run(argv, timeoutMs, stdin);
        if (argv.includes(u.settings) && writes++ < row.lose) writeFileSync(u.settings, '{"theme":"dark"}');
        return out;
      };
      expect((await u.run()).outcome, String(row.lose)).toBe(row.outcome);
      expect(JSON.parse(readFileSync(u.settings, 'utf8')), String(row.lose)).toEqual(row.left);
      expect(existsSync(u.stamp), String(row.lose)).toBe(row.stamped);
    }
  });

  it('never replaces a setting that is not a JSON object', async () => {
    for (const settings of ['null', '{"env":"A=b","autoUpdates":false}', '{"extraKnownMarketplaces":[]}', '{"extraKnownMarketplaces":{"market":"off"}}']) {
      const u = updater({ settings });
      expect((await u.run()).outcome, settings).toBe('failed');
      expect(readFileSync(u.settings, 'utf8'), settings).toBe(settings);
      expect(existsSync(u.stamp), settings).toBe(false);
    }
  });
});
