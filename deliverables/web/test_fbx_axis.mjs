import * as THREE from 'three';
import { FBXExporter } from '@comfyorg/fbx-exporter-three';
import fs from 'fs';
const scene = new THREE.Scene();
const mesh = new THREE.Mesh(new THREE.BoxGeometry(100, 60, 30), new THREE.MeshStandardMaterial());
mesh.name = 'test_cube';
mesh.position.set(10, 20, 30);
scene.add(mesh);
const cases = {
  zY: { axisUp: 'Z', axisForward: 'Y', unitScale: 100 },
  zX: { axisUp: 'Z', axisForward: 'X', unitScale: 100 },
  znX: { axisUp: 'Z', axisForward: '-X', unitScale: 100 },
  znY: { axisUp: 'Z', axisForward: '-Y', unitScale: 100 },
};
for (const [name, opt] of Object.entries(cases)) {
  fs.writeFileSync(`fbxtest/${name}.fbx`, new FBXExporter().parseSync(scene, opt));
  console.log(name);
}
