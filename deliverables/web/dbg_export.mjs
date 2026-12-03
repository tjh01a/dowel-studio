import * as THREE from 'three';
import { build3MF } from './src/export3mf.js';
// 造两个三角形：一个黑、一个黄
const pos = new Float32Array([
  0,0,0, 1,0,0, 0,1,0,
  0,0,1, 1,0,1, 0,1,1,
]);
const col = new Float32Array([
  0,0,0, 0,0,0, 0,0,0,
  1,1,0, 1,1,0, 1,1,0,
]);
const geo = new THREE.BufferGeometry();
geo.setAttribute('position', new THREE.BufferAttribute(pos,3));
geo.setAttribute('color', new THREE.BufferAttribute(col,3));
geo.setIndex(new THREE.BufferAttribute(new Uint32Array([0,1,2,3,4,5]),1));
const { blob } = await build3MF([{name:'t', geometry:geo}], ['#D6001C','#FFFFFF','#000000','#FFFF00'], ()=>{});
const JSZip = (await import('jszip')).default;
const zip = await JSZip.loadAsync(await blob.arrayBuffer());
const xml = await zip.file('3D/3dmodel.model').async('string');
console.log(xml.slice(xml.indexOf('<triangles>'), xml.indexOf('</triangles>')+12));
