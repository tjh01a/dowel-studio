/* 浏览器下载（v2.14 从 main.js 抽出）
 *
 * 原来是同一段「createObjectURL → <a>.click() → revokeObjectURL」手抄 5 遍，
 * 撤销延迟还一处 4000、一处 5000 ms。现在只有一个答案。
 *
 * 所有外部依赖都可注入（doc / urlApi / timers），所以能在 Node 里单测，
 * 不依赖真实浏览器。
 */
export function saveBlob(blob, filename, opts = {}) {
  const doc = opts.doc || (typeof document !== 'undefined' ? document : null);
  const urlApi = opts.urlApi || (typeof URL !== 'undefined' ? URL : null);
  const timers = opts.timers || { setTimeout: (typeof setTimeout !== 'undefined' ? setTimeout : null) };
  const delay = opts.delay == null ? 4000 : opts.delay;
  if (!doc || !urlApi) throw new Error('当前环境不能下载文件（缺少 document / URL）');

  const url = urlApi.createObjectURL(blob);
  const a = doc.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  (doc.body || doc.documentElement).appendChild(a);
  a.click();
  if (a.parentNode) a.parentNode.removeChild(a); else if (a.remove) a.remove();
  /* 撤销不能紧跟在 click 后面：部分浏览器还在读这个 blob。
     统一 4 s（调试导出以前是 5 s，没有理由，一并统一）。 */
  if (timers.setTimeout) timers.setTimeout(() => urlApi.revokeObjectURL(url), delay);
  return { url, filename };
}

export default { saveBlob };
