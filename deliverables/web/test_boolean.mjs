import fs from 'fs';
import Module from 'manifold-3d';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';

const wasm = await Module();
wasm.setup();
const { Manifold, Mesh } = wasm;

function loadSTL(path) {
  const buf = fs.readFileSync(path);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new STLLoader().parse(ab);
}

function toManifold(geo) {
  const pos = geo.attributes.position.array;
  let triVerts;
  if (geo.index) triVerts = new Uint32Array(geo.index.array);
  else { triVerts = new Uint32Array(pos.length / 3); for (let i = 0; i < triVerts.length; i++) triVerts[i] = i; }
  let m = new Mesh({ numProp: 3, vertProperties: new Float32Array(pos), triVerts });
  m.merge();
  return new Manifold(m);
}

const base = 'C:/Users/10104/WorkBuddy AI/2026-12-02-13-57-52/deliverables/dowel/out_final/';
const A = toManifold(loadSTL(base + 'part_11_holes.stl'));
const B = toManifold(loadSTL(base + 'part_2_holes.stl'));
console.log('A status', A.status(), 'vol', A.volume().toFixed(1), 'tris', A.numTri());
console.log('B status', B.status(), 'vol', B.volume().toFixed(1), 'tris', B.numTri());

const t0 = Date.now();
const cyl = Manifold.cylinder(9, 1.25, 1.25, 48, true);
const moved = cyl.transform([1,0,0,0, 0,1,0,0, 0,0,1,0, 155.6,139.1,104.8,1]);
const A2 = A.subtract(moved);
console.log('subtract ms', Date.now() - t0, 'status', A2.status(), 'vol', A2.volume().toFixed(1), 'tris', A2.numTri());
const out = A2.getMesh();
console.log('out verts', out.vertProperties.length / out.numProp, 'tris', out.triVerts.length / 3);
