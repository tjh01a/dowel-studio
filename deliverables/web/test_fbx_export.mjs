import * as THREE from 'three';
import { FBXExporter } from '@comfyorg/fbx-exporter-three';
import fs from 'fs';

const scene = new THREE.Scene();
const geo = new THREE.BoxGeometry(100, 60, 30);
const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ color: 0x4c9aff }));
mesh.name = 'test_cube';
mesh.position.set(10, 20, 30);
scene.add(mesh);

const cases = {
  threejs: { preset: 'threejs' },
  blender: { preset: 'blender' },
  zup1: { axisUp: 'Z', axisForward: '-Y', unitScale: 1 },
  zup100: { axisUp: 'Z', axisForward: '-Y', unitScale: 100 },
  unreal: { preset: 'unreal' },
};
fs.mkdirSync('fbxtest', { recursive: true });
for (const [name, opt] of Object.entries(cases)) {
  const bytes = new FBXExporter().parseSync(scene, opt);
  fs.writeFileSync(`fbxtest/${name}.fbx`, bytes);
  console.log(name, bytes.length);
}
