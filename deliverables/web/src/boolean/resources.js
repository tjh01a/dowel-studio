// A call owns its WASM handles and output meshes until it returns successfully.
export class GeometryScope {
  constructor() {
    this.resources = new Set();
  }
  own(resource) {
    this.resources.add(resource);
    return resource;
  }
  take(resource) {
    this.resources.delete(resource);
    return resource;
  }
  drop(resource) {
    if (!this.resources.delete(resource)) return;
    if (resource.delete) resource.delete();
    else resource.dispose();
  }
  close() {
    for (const resource of this.resources) this.drop(resource);
  }
}

export function volumeOf(solid, label) {
  const status = solid.status();
  if (String(status) !== 'NoError') throw new Error(label + '失败（' + status + '）');
  const volume = solid.volume();
  if (!Number.isFinite(volume)) throw new Error(label + '体积计算失败');
  return volume;
}
