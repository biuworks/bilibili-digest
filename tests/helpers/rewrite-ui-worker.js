// 真正终止 UI 的 JS 执行环境，不能仅忽略 UI 的 Promise 返回值。
const { parentPort, workerData } = require('node:worker_threads');
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const testFile = path.join(__dirname, '../sidepanel.test.js');
const harness = fs.readFileSync(testFile, 'utf8').split('const SEGMENTS = [')[0];
const createContext = new Function('require', '__dirname', harness + '\nreturn createContext;')(
  createRequire(testFile), path.dirname(testFile));
const ctx = createContext({ transcript: workerData.transcript });
const pending = new Map();
let sequence = 0;
ctx.chrome.runtime.sendMessage = (message) => new Promise((resolve, reject) => {
  const id = ++sequence;
  pending.set(id, { resolve, reject });
  parentPort.postMessage({ id, message });
});
parentPort.on('message', ({ id, result, error }) => {
  const callback = pending.get(id);
  if (!callback) return;
  pending.delete(id);
  if (error) callback.reject(new Error(error));
  else callback.resolve(result);
});
(async () => {
  ctx.state.bvid = workerData.bvid;
  await ctx.loadTranscript();
  if (workerData.start) {
    if (workerData.kind === 'translate') await ctx.setTranscriptMode('translated');
    else {
      // 调用真实面板入口；测试 API 单独导出 togglePolish。
      await ctx.togglePolish();
    }
  }
  parentPort.postMessage({ ready: true, state: {
    task: ctx.state.aiTasks.rewrite, translated: ctx.state.translated, polished: ctx.state.polished,
  } });
})();
