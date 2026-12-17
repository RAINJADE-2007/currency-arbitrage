"""Package a Windows release in a NEW directory. No downloads or installs are performed."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import shutil
import subprocess
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
APP_NAME = '套汇工作台'
CLIENT = ['app', 'batch-import', 'draft', 'graph-view', 'network-layout', 'reference-feed',
          'simulations', 'samples', 'workbench', 'results', 'result-image']
SERVER = ['native-engine', 'server', 'reference-rates']


def digest(path):
    with path.open('rb') as source:
        h = sha256()
        for part in iter(lambda: source.read(1024 * 1024), b''):
            h.update(part)
    return h.hexdigest()


def write_cmd(path, text):
    path.write_bytes(text.replace('\r\n', '\n').replace('\n', '\r\n').encode('ascii'))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('destination', type=Path)
    parser.add_argument('--node', type=Path, required=True, help='Windows x64 node.exe')
    parser.add_argument('--license', type=Path, required=True, help='Complete LICENSE for that Node release')
    parser.add_argument('--notices', type=Path, required=True, help='MinGW share/licenses directory')
    args = parser.parse_args()
    out = args.destination.resolve()
    folder, archive = out / APP_NAME, out / (APP_NAME + '_Windows_x64.zip')
    if folder.exists() or archive.exists():
        raise SystemExit('Choose a fresh destination. Existing packages are preserved.')
    node = args.node.resolve(strict=True)

    def node_value(expression):
        return subprocess.check_output([str(node), '-p', expression], text=True, timeout=10).strip()

    if node_value('process.platform + "/" + process.arch') != 'win32/x64':
        raise SystemExit('Expected a Windows x64 Node.js runtime')
    version = node_value('process.version')
    if int(version[1:].split('.')[0]) < 18:
        raise SystemExit('Use Node.js 18 or newer')
    if 'Node.js' not in args.license.read_text(encoding='utf-8'):
        raise SystemExit('Supply the matching Node license file')

    inputs = ['build/arbitrage.exe', 'build/arbitrage_web.exe', 'web/index.html', 'web/style.css']
    inputs += ['web/' + name + '.js' for name in CLIENT + SERVER]
    inputs += [p.relative_to(ROOT).as_posix() for p in sorted((ROOT / 'data').rglob('*.txt'))]
    inputs += ['data/classroom/README.md', 'data/methods/README.md']
    sources = {name: ROOT / name for name in inputs}
    sources['runtime/node.exe'] = node
    sources['runtime/LICENSE.txt'] = args.license
    for component in ['crt', 'gcc-libs', 'libwinpthread']:
        files = sorted((args.notices / component).glob('COPYING*'))
        if not files:
            raise SystemExit('Missing toolchain notices for ' + component)
        for src in files:
            sources['runtime/notices/' + component + '/' + src.name] = src
    for src in sources.values():
        if not src.is_file():
            raise SystemExit(f'Missing {src}. Build the current release before packaging.')
    folder.mkdir(parents=True)
    for dest, src in sources.items():
        file = folder / dest
        file.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(src, file)
        if digest(file) != digest(src):
            raise ValueError(f'Copy mismatch: {dest}')

    write_cmd(folder / '启动套汇工作台.cmd', (ROOT / 'start.cmd').read_text(encoding='ascii'))
    write_cmd(folder / '命令行模式.cmd',
              '@echo off\nsetlocal\npushd "%~dp0" || exit /b 1\n"build\\arbitrage.exe"\npopd\npause\n')
    guide = (ROOT / 'docs/便携版使用说明.txt').read_text(encoding='utf-8')
    guide += (f'\n运行环境为 Node.js {version} x64，许可和依赖声明见 runtime\\LICENSE.txt。\n'
              'MinGW 运行库声明见 runtime\\notices。文件校验值见 SHA256.txt。\n')
    (folder / '先读我.txt').write_bytes(guide.replace('\n', '\r\n').encode('utf-8-sig'))
    manifest = {'private': True, 'type': 'module', 'scripts': {'start': 'node web/server.js'}}
    (folder / 'package.json').write_text(json.dumps(manifest, indent=2) + '\n', encoding='utf-8')
    checks = {p.relative_to(folder).as_posix(): digest(p) for p in sorted(folder.rglob('*')) if p.is_file()}
    index = folder / 'SHA256.txt'
    index.write_bytes(''.join(f'{value}  {path}\n' for path, value in checks.items()).encode('utf-8'))
    checks[index.name] = digest(index)
    with ZipFile(archive, 'x', compression=ZIP_DEFLATED, compresslevel=6) as bundle:
        for name in checks:
            bundle.write(folder / name, f'{APP_NAME}/{name}')
    with ZipFile(archive) as bundle:
        if len(bundle.namelist()) != len(checks):
            raise ValueError('ZIP file count differs')
        for name, expected in checks.items():
            if sha256(bundle.read(f'{APP_NAME}/{name}')).hexdigest() != expected:
                raise ValueError(f'Archive mismatch: {name}')
    print(f'{archive.name} | Node {version} | {len(checks)} files checked | SHA256 {digest(archive)}')


if __name__ == '__main__':
    main()
