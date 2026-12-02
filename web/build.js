import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { basename, delimiter, dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

const project = new URL('../', import.meta.url);
const windows = process.platform === 'win32';
const roots = [...new Set([parse(fileURLToPath(project)).root, 'C:/'])];
const candidates = process.env.CXX ? [process.env.CXX] : ['g++', ...(windows
    ? roots.flatMap(root => ['msys64/ucrt64', 'msys64/mingw64', 'MinGW'].map(folder => join(root, folder, 'bin/g++.exe')))
    : [])];
function compilerEnv(candidate) {
    // GCC also launches cc1plus/as/ld, which need the compiler's DLL directory.
    return /[\\/]/u.test(candidate)
        ? { ...process.env, PATH: dirname(candidate) + delimiter + (process.env.PATH ?? '') }
        : process.env;
}
const compiler = candidates.find(candidate => {
    if (/[\\/]/u.test(candidate) && !existsSync(candidate)) return false;
    return spawnSync(candidate, ['--version'], { env: compilerEnv(candidate), windowsHide: true }).status === 0;
});
if (!compiler) {
    console.error('找不到可用的 C++ 编译器。请安装 MinGW-w64 / GCC，将 g++ 加入 PATH，或将 CXX 设置为 g++.exe 的完整路径。');
    process.exit(1);
}
console.log(`使用 C++ 编译器：${compiler}`);
const suffix = process.platform === 'win32' ? '.exe' : '';
const core = ['src/dag.cpp', 'src/graph.cpp', 'src/detector.cpp', 'src/cycle.cpp', 'src/data_io.cpp'];

mkdirSync(new URL('build/', project), { recursive: true });

function run(args) {
    const result = spawnSync(compiler, args, {
        cwd: fileURLToPath(project),
        stdio: 'inherit',
        env: compilerEnv(compiler),
        windowsHide: true,
    });
    if (result.error) {
        console.error('找不到可用的 C++ 编译器，请将 g++ 加入 PATH 或设置 CXX。');
        process.exit(1);
    }
    if (result.status !== 0) process.exit(result.status || 1);
}

function compile(source) {
    // 直接输出对象文件。-pipe 避免 MinGW 通过含中文的临时目录传递汇编文件。
    const object = `build/${basename(source, '.cpp')}.o`;
    run(['-std=c++11', '-Wall', '-Wextra', '-Wpedantic', '-Iinclude', '-pipe', '-c', source, '-o', object]);
    return object;
}

const objects = core.map(compile);
for (const [source, target] of [['src/main.cpp', 'arbitrage'], ['web/bridge.cpp', 'arbitrage_web']]) {
    // Include libstdc++, libgcc and winpthreads so a fresh Windows shell needs no MinGW PATH.
    run([...objects, compile(source), ...(windows ? ['-static'] : []), '-o', `build/${target}${suffix}`]);
}
