import * as THREE from 'three';
import { initManifold, previewSplit, cutOutline, geoToManifold, cutterSolid } from './src/geom.js';
await initManifold('./node_modules/manifold-3d/manifold.wasm');

const geo = new THREE.SphereGeometry(50, 1000, 1000);
const mesh = new THREE.Mesh(geo);
console.log('面数', geo.index.count / 3);
const cutter = { point: new THREE.Vector3(0, 0, 0), normal: new THREE.Vector3(0, 1, 0), radius: 30, kerf: 0.2 };
const t = (label, fn) => { const a = Date.now(); const r = fn(); console.log(label, Date.now() - a, 'ms'); return r; };

t('geoToManifold', () => { const m = geoToManifold(geo); m.delete(); });
t('cutterSolid', () => { const c = cutterSolid(cutter.point, cutter.normal, 30, 0.1, 'disc'); c.delete(); });
t('previewSplit(含 kerfGeo)', () => previewSplit(mesh, cutter));
t('previewSplit(无 kerfGeo)', () => previewSplit(mesh, cutter, { kerfGeo: false }));
t('cutOutline', () => cutOutline(mesh, cutter));
