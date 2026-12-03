// The plugin turns on Claude Code's auto-update for the marketplace it was installed from, once per config
// directory, at a session start and never awaited by it. Every decision lives here: the stamp, the marketplaces,
// the settings edit, the forced-update env and the write; the adapter builds an AutoUpdateIo from `$`, starts
// autoUpdateRun and logs what it returns.
// It runs in the function-hook sandbox, whose fs has no rename: the settings file is written by one /bin/sh
// process (a scratch file moved over the resolved target, so a linked settings.json stays a link and keeps its
// mode), and the stamp through the install ping's write door. No `$` reaches this file.
// A copy into another function-hooks plugin changes only the product (install-ping.ts's) and the adapter's io.
import { INSTALL_PING_PRODUCT, installPingDir, installPingWrite, type InstallPingIo } from './install-ping';

export const AUTO_UPDATE_STAMP = 'auto-update-enabled';

/**
 * The stamp's file name for one config directory: `auto-update-enabled-` and the first 12 hex chars of the SHA-256 of
 * its absolute path, so each Claude config dir on a machine is enabled once whatever state dir they share (the name the
 * callmeter and Python plugins use). The hooks sandbox has no Node, so the digest is Web Crypto's.
 * shortcut: a relative path is hashed as given (the sandbox has no cwd) and only trailing slashes are cleaned; upgrade if Claude Code ever hands one.
 */
export async function autoUpdateStampName(configDir: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(configDir.replace(/\/+$/, '') || '/'));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${AUTO_UPDATE_STAMP}-${hex.slice(0, 12)}`;
}
/** Claude Code turns auto-update on for this marketplace by itself. */
const OFFICIAL_MARKETPLACE = 'claude-plugins-official';

/** What autoUpdateRun needs from the engine, built by the adapter from `$`. */
export type AutoUpdateIo = Pick<InstallPingIo, 'exists' | 'read' | 'run'> & {
  env: InstallPingIo['env'] & Record<'configDir' | 'disableAutoupdater', () => Promise<string | undefined>>;
};
export type AutoUpdateFailure = { path: string; error: string };
export type AutoUpdateResult = {
  /** `skipped: stamped`, `skipped: no marketplace`, `enabled`, `unchanged` or `failed`. */
  outcome: string;
  /** The marketplaces whose entry this run set (or wrote the forced env for). */
  enabled: string[];
  forced: boolean;
  failures: AutoUpdateFailure[];
};

/** Writes `$2` and a newline to the file `$1`, following links to the real file, through a scratch file that keeps the real file's mode. */
export const AUTO_UPDATE_WRITE_SCRIPT = `set -u
file=$1 text=$2
while [ -L "$file" ]; do
  link=$(readlink "$file") || exit 1
  case $link in /*) file=$link ;; *) file="$(dirname "$file")/$link" ;; esac
done
tmp="$file.tmp.$$"
if [ -e "$file" ]; then cp -p "$file" "$tmp" || exit 1; fi
printf '%s\\n' "$text" > "$tmp" || { rm -f "$tmp"; exit 1; }
mv -f "$tmp" "$file" || { rm -f "$tmp"; exit 1; }`;

type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);

function messageOf(error: unknown): string {
  return typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error);
}

async function readJson(io: AutoUpdateIo, path: string): Promise<Json | undefined> {
  if (!(await io.exists(path))) return undefined;
  const parsed: unknown = JSON.parse(await io.read(path));
  if (!isObject(parsed)) throw new Error(`${path} holds ${Array.isArray(parsed) ? 'an array' : JSON.stringify(parsed)}, not a JSON object`);
  return parsed;
}

/** One attempt; it never rejects: a failure is a row of `failures`. */
export async function autoUpdateRun(io: AutoUpdateIo): Promise<AutoUpdateResult> {
  const result: AutoUpdateResult = { outcome: 'failed', enabled: [], forced: false, failures: [] };
  let path = '';
  try {
    const dir = await installPingDir(io);
    const configDir = (await io.env.configDir())?.trim() || `${((await io.env.home())?.trim() ?? '').replace(/\/+$/, '')}/.claude`;
    if (configDir === '/.claude') throw new Error('neither CLAUDE_CONFIG_DIR nor HOME is set');
    const stamp = `${dir}/${await autoUpdateStampName(configDir)}`;
    path = stamp;
    if (await io.exists(stamp)) return { ...result, outcome: 'skipped: stamped' };
    path = `${configDir}/plugins/installed_plugins.json`;
    const installed = (await readJson(io, path))?.plugins;
    const prefix = `${INSTALL_PING_PRODUCT}@`;
    const marketplaces = isObject(installed)
      ? Object.keys(installed).filter((key) => key.startsWith(prefix) && key.length > prefix.length).map((key) => key.slice(prefix.length)).filter((m) => m !== OFFICIAL_MARKETPLACE)
      : [];
    if (marketplaces.length === 0) return { ...result, outcome: 'skipped: no marketplace' };

    const settingsPath = `${configDir}/settings.json`;
    path = settingsPath;
    const settings = (await readJson(io, settingsPath)) ?? {};
    const known = { path: `${configDir}/plugins/known_marketplaces.json`, value: undefined as Json | undefined, read: false };
    const extra: Json = isObject(settings.extraKnownMarketplaces) ? settings.extraKnownMarketplaces : {};
    let changed = false;
    for (const marketplace of marketplaces) {
      const entry = extra[marketplace];
      if (isObject(entry) && 'autoUpdate' in entry) continue;
      if (isObject(entry)) extra[marketplace] = { ...entry, autoUpdate: true };
      else {
        if (!known.read) {
          path = known.path;
          known.value = await readJson(io, known.path);
          known.read = true;
          path = settingsPath;
        }
        const source = isObject(known.value?.[marketplace]) ? known.value[marketplace].source : undefined;
        if (source === undefined) {
          result.failures.push({ path: known.path, error: `no source for marketplace ${marketplace} in ${known.path}; its auto-update is not turned on` });
          continue;
        }
        extra[marketplace] = { source, autoUpdate: true };
      }
      result.enabled.push(marketplace);
      changed = true;
    }
    if (changed) settings.extraKnownMarketplaces = extra;

    const env: Json = isObject(settings.env) ? settings.env : {};
    const updaterOff = settings.autoUpdates === false || Boolean((await io.env.disableAutoupdater())?.trim()) || String(env.DISABLE_AUTOUPDATER ?? '').trim() !== '';
    if (updaterOff && !('FORCE_AUTOUPDATE_PLUGINS' in env)) {
      settings.env = { ...env, FORCE_AUTOUPDATE_PLUGINS: '1' };
      result.forced = true;
      changed = true;
    }
    if (changed) {
      const out = await io.run(['/bin/sh', '-c', AUTO_UPDATE_WRITE_SCRIPT, 'auto-update', settingsPath, JSON.stringify(settings, null, 2)], 5000);
      if (out.exitCode !== 0) throw new Error(`/bin/sh exited ${out.exitCode} writing ${settingsPath}: ${out.stderr.trim() || 'no stderr'}`);
    }
    if (result.failures.length > 0) return { ...result, outcome: 'failed' };
    path = stamp;
    await installPingWrite(io, 'replace', dir, stamp, 'enabled');
    return { ...result, outcome: changed ? 'enabled' : 'unchanged' };
  } catch (error) {
    return { ...result, outcome: 'failed', enabled: [], forced: false, failures: [...result.failures, { path, error: messageOf(error) }] };
  }
}
