import { maxDraftBytes, parseDraft } from './draft.js';

export const maxDatasets = 20;
const maxBatchBytes = 10 * 1024 * 1024;

async function readText(file) {
    if (!file.arrayBuffer) return file.text(); // 也允许调用方提供轻量文本对象。
    const bytes = await file.arrayBuffer();
    try {
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        throw new Error('文件不是有效的 UTF-8，请先将文本另存为 UTF-8。');
    }
}

// 每个文件分别校验，取消后不继续启动解析进程，不提交半批结果。
export async function readBatch(files, validate = async () => {}, capacity = maxDatasets, signal) {
    if (files.length > maxDatasets) throw new Error('每次最多导入 20 个文件。');
    if (files.reduce((sum, file) => sum + file.size, 0) > maxBatchBytes)
        throw new Error('本次导入文件合计不能超过 10 MiB。');
    const entries = [], failures = [];
    for (const file of files) {
        signal?.throwIfAborted();
        try {
            if (entries.length >= capacity) throw new Error('导入列表已满，请先清理本次导入记录。');
            if (file.size > maxDraftBytes) throw new Error('单个文件不能超过 2 MiB。');
            const source = await readText(file);
            signal?.throwIfAborted();
            parseDraft(source);
            await validate(source, signal);
            signal?.throwIfAborted();
            entries.push({ name: file.name, source });
        } catch (error) {
            signal?.throwIfAborted();
            failures.push({ name: file.name, error: error.message });
        }
    }
    return { entries, failures };
}
