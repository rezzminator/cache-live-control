// The plugin's anonymous install count: at most one ping per UTC day (a random id, the version, the OS and
// arch), started at a session start and never awaited by it. Every decision lives here: the off switches, the
// id, the day, the payload, the post, the record and the notice; the adapter builds an InstallPingIo from `$`,
// starts installPingSend and logs the failure it returns as one warning.
// It runs in the function-hook sandbox, with no Node API: files are read through the io and written by one
// /bin/sh process, since $.fs.write sets no mode and has no exclusive create; the OS and arch come from
// `uname -s -m`, since `$` names neither. No `$` reaches this file: Claude Code before 2.1.309 refuses a hooks
// module that passes `$` across an import, and then loads none of the plugin.
// A copy into another function-hooks plugin changes only the product below, and in its adapter the offline
// variable's literal name.

/** The plugin's manifest `name`: the product counted, the state directory's name. */
export const INSTALL_PING_PRODUCT = 'cache-live-control';
/** The plugin's own off switch, `{PRODUCT}_INSTALL_PING_OFFLINE`; the adapter reads it by this literal name. */
export const INSTALL_PING_OFFLINE = `${INSTALL_PING_PRODUCT.toUpperCase().replaceAll('-', '_')}_INSTALL_PING_OFFLINE`;

export const INSTALL_PING_ENDPOINT = 'https://install-ping.rezzminator.workers.dev/v1/ping';
/** The bound on the whole request, and on each file write. */
export const INSTALL_PING_TIMEOUT_MS = 5000;
/** Said once, by the run that creates the id; Claude Code puts the plugin's name before it. */
export const INSTALL_PING_NOTICE = `anonymous install count on (random id, version, OS, arch); set ${INSTALL_PING_OFFLINE}=1 to turn it off`;

export type InstallPingStep = 'env' | 'home' | 'version' | 'id' | 'day' | 'platform' | 'post' | 'record';
export type InstallPingFailure = { step: InstallPingStep; endpoint: string; path: string; error: string };
/** `outcome`: `refused: {why}`, `skipped: sent {day}`, `sent {event}`, or `failed at {step}` with its failure. */
export type InstallPingResult = { outcome: string; failure?: InstallPingFailure };

/**
 * What the ping needs from the engine, built by the adapter from `$`: each environment value is read only when
 * asked, so a refusal reads no later one and a failed read names its step.
 */
export type InstallPingIo = {
  /** The plugin's install folder, holding `.claude-plugin/plugin.json`; read only when the version is. */
  root: () => string;
  env: Record<'offline' | 'doNotTrack' | 'ci' | 'githubActions' | 'xdgStateHome' | 'home', () => Promise<string | undefined>>;
  exists: (path: string) => Promise<boolean>;
  read: (path: string) => Promise<string>;
  run: (argv: string[], timeoutMs: number) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
  now: () => Promise<number>;
  sleep: (ms: number) => Promise<void>;
  fetch: (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<{ status: number; text: string }>;
  log: (text: string) => void;
};

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const VERSION = /^v?[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]{1,32})?$/;
const ARCH = /^[a-z0-9_]{1,16}$/;
const UNAME_OS: Record<string, string> = { linux: 'linux', darwin: 'darwin', freebsd: 'freebsd' };
const UNAME_ARCH: Record<string, string> = { x86_64: 'amd64', aarch64: 'arm64', i386: '386', i686: '386', armv6l: 'arm', armv7l: 'arm' };

/**
 * Writes `$4` and a newline to the file `$3` in the directory `$2`, made 0700, the file 0600 (umask 077).
 * `replace` renames a scratch file over it; `create` hard-links one into place, which fails when the file
 * exists (exit 3), so two first runs racing keep one id.
 */
export const INSTALL_PING_WRITE_SCRIPT = `set -u
umask 077
mode=$1 dir=$2 file=$3 text=$4
mkdir -p "$dir" || exit 1
tmp="$file.tmp.$$"
printf '%s\\n' "$text" > "$tmp" || { rm -f "$tmp"; exit 1; }
if [ "$mode" = create ]; then
  if ln "$tmp" "$file" 2>/dev/null; then rm -f "$tmp"; exit 0; fi
  rm -f "$tmp"
  if [ -e "$file" ]; then exit 3; fi
  printf '%s: the new file could not be linked into place\\n' "$file" >&2
  exit 1
fi
mv -f "$tmp" "$file" || { rm -f "$tmp"; exit 1; }`;

function messageOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error);
}

/** The switch rule: on for any non-empty value but `0` or `false`, trimmed, in any case. */
export function installPingSwitchOn(value: string | undefined): boolean {
  const trimmed = (value ?? '').trim();
  return trimmed !== '' && trimmed !== '0' && trimmed.toLowerCase() !== 'false';
}

/** `uname -s -m`'s answer in Go's GOOS and GOARCH spelling, or why the counter would refuse it. */
export function installPingPlatform(uname: string): { os: string; arch: string } | { error: string } {
  const answered = `uname -s -m answered ${JSON.stringify(uname.trim())}`;
  const [system = '', machine = ''] = uname.trim().toLowerCase().split(/\s+/);
  const os = /^(mingw|msys|cygwin)/.test(system) ? 'windows' : Object.hasOwn(UNAME_OS, system) ? UNAME_OS[system] : undefined;
  if (os === undefined) return { error: `${answered}: no OS the counter takes` };
  const arch = Object.hasOwn(UNAME_ARCH, machine) ? UNAME_ARCH[machine]! : machine;
  if (!ARCH.test(arch)) return { error: `${answered}: no architecture the counter takes` };
  return { os, arch };
}

// The sandbox has no `process`; under vitest the host's is visible, so no test can reach the production endpoint.
function installPingUnderTestRunner(): boolean {
  const host = globalThis as { process?: { env?: Record<string, string | undefined> } };
  return host.process?.env?.VITEST !== undefined;
}

/** Why nothing may be sent, checked before any file is touched; undefined when a ping may go. */
async function installPingRefusal(io: InstallPingIo, endpoint: string): Promise<string | undefined> {
  if (installPingSwitchOn(await io.env.offline())) return INSTALL_PING_OFFLINE;
  if (installPingSwitchOn(await io.env.doNotTrack())) return 'DO_NOT_TRACK';
  if (installPingSwitchOn(await io.env.ci())) return 'CI';
  if ((await io.env.githubActions()) === 'true') return 'GITHUB_ACTIONS';
  if (endpoint === INSTALL_PING_ENDPOINT && installPingUnderTestRunner()) return 'test runner';
  return undefined;
}

/** `${XDG_STATE_HOME:-$HOME/.local/state}/{product}`; a relative XDG_STATE_HOME is ignored, as the XDG spec says. */
async function installPingDir(io: InstallPingIo): Promise<string> {
  const xdg = (await io.env.xdgStateHome())?.trim();
  if (xdg?.startsWith('/')) return `${xdg.replace(/\/+$/, '')}/${INSTALL_PING_PRODUCT}`;
  const home = (await io.env.home())?.trim();
  if (!home) throw new Error('neither XDG_STATE_HOME nor HOME is set');
  return `${home.replace(/\/+$/, '')}/.local/state/${INSTALL_PING_PRODUCT}`;
}

async function installPingVersion(io: InstallPingIo, manifestPath: string): Promise<string> {
  const manifest: unknown = JSON.parse(await io.read(manifestPath));
  const version = typeof manifest === 'object' && manifest !== null && 'version' in manifest ? manifest.version : undefined;
  if (typeof version !== 'string' || !VERSION.test(version)) throw new Error(`${manifestPath} holds version ${JSON.stringify(version)}, not [v]MAJOR.MINOR.PATCH[-suffix]`);
  return version;
}

/** The file's trimmed text, or undefined when it does not exist. */
async function installPingRead(io: InstallPingIo, path: string): Promise<string | undefined> {
  return (await io.exists(path)) ? (await io.read(path)).trim() : undefined;
}

/** False when `create` found the file already there. */
async function installPingWrite(io: InstallPingIo, how: 'create' | 'replace', dir: string, path: string, text: string): Promise<boolean> {
  const out = await io.run(['/bin/sh', '-c', INSTALL_PING_WRITE_SCRIPT, 'install-ping', how, dir, path, text], INSTALL_PING_TIMEOUT_MS);
  if (how === 'create' && out.exitCode === 3) return false;
  if (out.exitCode !== 0) throw new Error(`/bin/sh exited ${out.exitCode} writing ${path}: ${out.stderr.trim() || 'no stderr'}`);
  return true;
}

/** The install id, created when missing and replaced when it holds no lowercase UUIDv4; `created` when this run's id is the one on disk. */
async function installPingId(io: InstallPingIo, dir: string, path: string): Promise<{ id: string; created: boolean }> {
  const held = await installPingRead(io, path);
  if (held !== undefined && ID.test(held)) return { id: held, created: false };
  const fresh = crypto.randomUUID();
  if (!ID.test(fresh)) throw new Error(`crypto.randomUUID() answered ${JSON.stringify(fresh)}, not a lowercase UUIDv4`);
  const wrote = await installPingWrite(io, held === undefined ? 'create' : 'replace', dir, path, fresh);
  // Read back: a racing run's replacement wins, and every run then sends what is on disk.
  const onDisk = await installPingRead(io, path);
  if (onDisk === undefined || !ID.test(onDisk)) throw new Error(`${path} holds ${JSON.stringify(onDisk)} after the write, not a lowercase UUIDv4`);
  return { id: onDisk, created: wrote && onDisk === fresh };
}

async function installPingUname(io: InstallPingIo): Promise<{ os: string; arch: string }> {
  const out = await io.run(['uname', '-s', '-m'], INSTALL_PING_TIMEOUT_MS);
  if (out.exitCode !== 0) throw new Error(`uname -s -m exited ${out.exitCode}: ${out.stderr.trim() || 'no stderr'}`);
  const platform = installPingPlatform(out.stdout);
  if ('error' in platform) throw new Error(platform.error);
  return platform;
}

async function installPingPost(io: InstallPingIo, endpoint: string, body: string): Promise<void> {
  // The engine's fetch takes no timeout, so a clock wait bounds it; the loser settles into a promise already settled.
  const response = await new Promise<{ status: number; text: string }>((resolve, reject) => {
    io.sleep(INSTALL_PING_TIMEOUT_MS).then(() => reject(new Error(`no answer within ${INSTALL_PING_TIMEOUT_MS} ms`)), reject);
    io.fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }).then(resolve, reject);
  });
  if (response.status < 200 || response.status > 299) throw new Error(`the install counter answered ${response.status}: ${response.text.trim().slice(0, 512)}`);
}

/**
 * One attempt: refused, skipped (today already stored), sent, or failed at a step. It never rejects; the caller
 * logs the failure it returns. `endpoint` is the one seam a test points at its own fake.
 */
export async function installPingSend(io: InstallPingIo, endpoint: string = INSTALL_PING_ENDPOINT): Promise<InstallPingResult> {
  let step: InstallPingStep = 'env';
  let path = '';
  try {
    const why = await installPingRefusal(io, endpoint);
    if (why !== undefined) return { outcome: `refused: ${why}` };
    step = 'home';
    const dir = await installPingDir(io);
    step = 'version';
    path = `${io.root()}/.claude-plugin/plugin.json`;
    const version = await installPingVersion(io, path);
    step = 'id';
    path = `${dir}/install-id`;
    const { id, created } = await installPingId(io, dir, path);
    if (created) io.log(INSTALL_PING_NOTICE);
    step = 'day';
    path = `${dir}/install-ping-day`;
    const dayPath = path;
    const today = new Date(await io.now()).toISOString().slice(0, 10);
    const last = await installPingRead(io, dayPath);
    if (last === today) return { outcome: `skipped: sent ${today}` };
    const event = created || last === undefined ? 'install' : 'daily';
    step = 'platform';
    path = '';
    const { os, arch } = await installPingUname(io);
    step = 'post';
    await installPingPost(io, endpoint, JSON.stringify({ id, product: INSTALL_PING_PRODUCT, version, os, arch, plugins: [], event }));
    step = 'record';
    path = dayPath;
    await installPingWrite(io, 'replace', dir, dayPath, today);
    return { outcome: `sent ${event}` };
  } catch (error) {
    return { outcome: `failed at ${step}`, failure: { step, endpoint, path, error: messageOf(error) } };
  }
}
