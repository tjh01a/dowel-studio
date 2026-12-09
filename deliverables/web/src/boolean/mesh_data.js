import { BufferGeometry, BufferAttribute, Vector3 } from 'three';

// Send only attributes used by machining. Inputs are structured-cloned by
// postMessage so the renderer and undo history keep their original buffers.
export function packGeometry(geo, transfers) {
  const attributes = {};
  for (const name of ['position', 'color', 'normal']) {
    const attr = geo.getAttribute(name);
    if (!attr || (!transfers && name === 'normal')) continue;
    attributes[name] = { array: attr.array, itemSize: attr.itemSize, normalized: attr.normalized };
    transfers?.add(attr.array.buffer);
  }
  const index = geo.index?.array;
  if (index) transfers?.add(index.buffer);
  const { faceMaskId, maskTable, baseExtruder } = geo.userData;
  if (faceMaskId) transfers?.add(faceMaskId.buffer);
  return { attributes, index, userData: { faceMaskId, maskTable, baseExtruder } };
}

export function unpackGeometry(data) {
  const geo = new BufferGeometry();
  for (const [name, a] of Object.entries(data.attributes))
    geo.setAttribute(name, new BufferAttribute(a.array, a.itemSize, a.normalized));
  if (data.index) geo.setIndex(new BufferAttribute(data.index, 1));
  geo.userData = data.userData;
  return geo;
}

export const vector = p => p && new Vector3(p.x, p.y, p.z);
