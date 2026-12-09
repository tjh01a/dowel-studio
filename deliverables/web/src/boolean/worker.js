import { generate, initManifold, previewCarve, takeRepairInfo } from '../geom.js';
import { packGeometry, unpackGeometry, vector } from './mesh_data.js';

self.onmessage = async ({ data }) => {
  try {
    await initManifold(new URL('./manifold.wasm', self.location.href).href);
    const { operation, params, info } = data;
    const parts = data.meshes.map(g => ({ geometry: unpackGeometry(g) }));
    for (const key of ['center', 'normal', 'u', 'v']) info[key] = vector(info[key]);
    info.pts = info.pts?.map(vector);
    params.positions = params.positions?.map(vector);
    params.axes = params.axes?.map(vector);
    params.extras = parts.slice(2);
    const buffers = new Set();
    const pack = g => packGeometry(g, buffers);
    let result;
    if (operation === 'preview') {
      result = previewCarve(parts[0], parts[1], info, params);
      for (const item of result.items) item.geo = pack(item.geo);
    } else if (operation === 'pins') {
      result = generate(parts[0], parts[1], info, params, true);
    } else {
      result = generate(parts[0], parts[1], info, params);
      result.geoA = pack(result.geoA);
      result.geoB = pack(result.geoB);
      result.dowelGeos = result.dowelGeos.map(pack);
      for (const extra of result.extraResults) {
        extra.part = params.extras.indexOf(extra.part);
        if (extra.geo) extra.geo = pack(extra.geo);
      }
      result.repairedHoles = takeRepairInfo()?.holes || 0;
    }
    self.postMessage({ result }, [...buffers]);
  } catch (e) { self.postMessage({ error: e.message || String(e) }); }
};
