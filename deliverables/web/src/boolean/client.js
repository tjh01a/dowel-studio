import { packGeometry, unpackGeometry, vector } from './mesh_data.js';

export async function runJoint(operation, a, b, info, params, signal) {
  signal?.throwIfAborted();
  const extras = operation !== 'generate' ? [] : [...new Set(params.extras || [])].filter(m => m?.geometry && m !== a && m !== b);
  const meshes = [a, b, ...extras].map(m => packGeometry(m.geometry));
  const worker = new Worker(new URL('./joint-worker.js', import.meta.url), { type: 'module' });
  let abort;
  try {
    const result = await new Promise((resolve, reject) => {
      abort = () => reject(signal.reason);
      signal?.addEventListener('abort', abort, { once: true });
      worker.onerror = e => reject(new Error(e.message || '几何计算线程启动失败'));
      worker.onmessageerror = () => reject(new Error('读取计算结果失败'));
      worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result);
      worker.postMessage({ operation, meshes, info, params: { ...params, extras: [] } });
    });
    if (operation === 'preview') {
      for (const item of result.items) item.geo = unpackGeometry(item.geo);
    } else if (operation === 'pins') {
      for (const pl of result.plans) {
        pl.anchor = vector(pl.anchor);
        pl.axis = vector(pl.axis);
        pl.probe.sA = vector(pl.probe.sA);
        pl.probe.sB = vector(pl.probe.sB);
      }
    } else {
      result.geoA = unpackGeometry(result.geoA);
      result.geoB = unpackGeometry(result.geoB);
      result.dowelGeos = result.dowelGeos.map(unpackGeometry);
      result.positions = result.positions.map(vector);
      for (const extra of result.extraResults) {
        extra.part = extras[extra.part];
        if (extra.geo) extra.geo = unpackGeometry(extra.geo);
      }
    }
    return result;
  } finally {
    signal?.removeEventListener('abort', abort);
    worker.terminate();
  }
}
