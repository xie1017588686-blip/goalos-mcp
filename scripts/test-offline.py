"""Exercise the local candidate using only throwaway workspaces and loopback fixtures."""
import os
from pathlib import Path
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
TEST = ROOT / "test"
HYGIENE = TEST / "hygiene.test.mjs"
NODE = ["node", "--disable-warning=ExperimentalWarning", "--experimental-sqlite", "--test"]
# No inherited GoalOS, GitHub, Codex, proxy or engine settings.
BASE = {key: os.environ[key] for key in (
    "SystemRoot", "SystemDrive", "ComSpec", "ProgramFiles", "ProgramFiles(x86)", "PATHEXT",
    "PATH", "WINDIR", "PROCESSOR_ARCHITECTURE", "NUMBER_OF_PROCESSORS", "OS"
) if key in os.environ}
BASE.update(GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull, GIT_TERMINAL_PROMPT="0",
            GIT_ALLOW_PROTOCOL="file", PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")


def run(command, env):
    return subprocess.run(command, cwd=ROOT, env=env).returncode


def fixture_root():
    if os.name != "nt":
        return TEST
    scratch = Path(tempfile.gettempdir()).resolve()
    # Some desktop hosts put TEMP beneath their private application store.
    # Mock deliverables need an ordinary temporary folder. Keep all reader
    # protections in effect, including checks of the parent directories.
    restricted = {"应用数据", "运行数据", "本地缓存", "待删除", "node_modules", "memories_v2", "__pycache__", "supabase"}
    def ordinary(folder):
        return not restricted.intersection(x.casefold() for x in folder.parts)
    if ordinary(scratch):
        return scratch
    local = os.environ.get("LOCALAPPDATA")
    if local and Path(local).is_absolute():
        folder = (Path(local) / "Temp").resolve()
        if folder.is_dir() and ordinary(folder):
            return folder
    raise RuntimeError("Use a regular Windows TEMP folder outside a private data directory for fixtures.")


def main():
    suites = [str(file.relative_to(ROOT)) for file in sorted(TEST.glob("*.test.mjs")) if file != HYGIENE]
    # Git for Windows may reject long working directories or report long files
    # as modified. Use the OS scratch root so positive recovery fixtures do not
    # inherit the length of the source checkout on top of their move paths.
    scratch = fixture_root()
    with tempfile.TemporaryDirectory(prefix=".goalos-test-", dir=scratch) as home:
        env = BASE.copy()
        env.update({key: home for key in (
            "TEMP", "TMP", "TMPDIR", "GOALOS_TEST_TEMP_BASE", "GOALOS_HOOK_TEST_ROOT",
            "GIT_CEILING_DIRECTORIES", "USERPROFILE", "HOME", "LOCALAPPDATA", "APPDATA"
        )})
        # Keep the suite on local test ports even on a connected machine.
        guard = Path(home) / "loopback.mjs"
        guard.write_text("""
import { Socket } from 'node:net';
const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const opts = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof opts === 'object' ? opts?.host : typeof args[1] === 'string' ? args[1] : undefined;
  if (host && !['127.0.0.1', '::1', 'localhost'].includes(host)) throw Error('Only local fixtures are allowed.');
  return connect.apply(this, args);
};
""", encoding="utf-8")
        env["NODE_OPTIONS"] = "--import=" + guard.as_uri()
        node = run(NODE + ["--test-concurrency=4", *suites], env)
        hook = run([sys.executable, "-I", "-S", "-B", "test/test-codex-temp-closeout.py"], env)

    # Check every file after the SQLite fixtures have closed. No exclusions added.
    env.pop("NODE_OPTIONS")
    hygiene = run(NODE + [str(HYGIENE.relative_to(ROOT))], env)
    return int(bool(node or hook or hygiene))


if __name__ == "__main__":
    raise SystemExit(main())
