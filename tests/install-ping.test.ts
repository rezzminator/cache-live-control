import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { INSTALL_PING_ENDPOINT, installPingPlatform, installPingSend, type InstallPingIo } from '../plugins/cache-live-control/src/install-ping.ts';

// A stand-in io over a real state directory: the files and their modes are the module's own, written by
// the /bin/sh it runs; the network is the one endpoint seam, answered from `answer`; uname answers as told.
const ENDPOINT = 'http://install-ping.test/v1/ping';
const NOV_30 = Date.UTC(2026, 10, 30, 12);
const DAY_MS = 86_400_000;
const ID_LINE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\n$/;
const NOTICE = 'anonymous install count on (random id, version, OS, arch); set CACHE_LIVE_CONTROL_INSTALL_PING_OFFLINE=1 to turn it off';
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
  const screen: string[] = [];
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
    log: (text) => { screen.push(text); },
  };
  return {
    state,
    idPath: join(state, 'install-id'),
    dayPath: join(state, 'install-ping-day'),
    manifestPath,
    posts,
    screen,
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

  it('on the first run creates a private id, says so once, sends install and records the day', async () => {
    const ping = engine();
    expect(await ping.send()).toEqual({ outcome: 'sent install' });
    const id = read(ping.idPath);
    expect(id, ping.idPath).toMatch(ID_LINE);
    expect(ping.posts).toEqual([post(id.trim(), 'install')]);
    expect(ping.screen).toEqual([NOTICE]);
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
    expect(ping.screen).toEqual([NOTICE]);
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
    expect(ping.screen).toEqual([NOTICE]);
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
      expect(ping.screen, held).toEqual([NOTICE]);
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
    expect(ping.screen).toEqual([NOTICE]);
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
