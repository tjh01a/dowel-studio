import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';

export class Viewport3D {
  constructor(container, callbacks = {}) {
    this.container = container;
    this.callbacks = callbacks;
    this.scene = new THREE.Scene();
    this.scene.background = null;

    // Z-up convention (matches 3D printing slicers like Bambu Studio / OrcaSlicer)
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);

    const w = container.clientWidth || 800;
    const h = container.clientHeight || 600;
    this.camera = new THREE.PerspectiveCamera(42, w / h, 0.2, 5000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(160, -210, 140);

    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    container.appendChild(this.renderer.domElement);

    // Studio lighting
    this.scene.add(new THREE.HemisphereLight(0xf4f7ff, 0x262c38, 0.95));
    const dir1 = new THREE.DirectionalLight(0xffffff, 0.9);
    dir1.position.set(150, -180, 240);
    this.scene.add(dir1);
    const dir2 = new THREE.DirectionalLight(0xbad6ff, 0.45);
    dir2.position.set(-160, 180, 90);
    this.scene.add(dir2);

    // Bambu 256x256 mm build plate grid on Z = 0
    this.grid = new THREE.GridHelper(256, 16, 0x2c3648, 0x1d2432);
    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);

    // Groups
    this.partsGroup = new THREE.Group();
    this.dowelsGroup = new THREE.Group();
    this.ghostPinsGroup = new THREE.Group();
    this.hoverPinGroup = new THREE.Group();
    this.cutPreviewGroup = new THREE.Group();
    this.ringStrokesGroup = new THREE.Group();
    this.helpersGroup = new THREE.Group();
    this.scene.add(
      this.partsGroup,
      this.dowelsGroup,
      this.ghostPinsGroup,
      this.hoverPinGroup,
      this.cutPreviewGroup,
      this.ringStrokesGroup,
      this.helpersGroup,
    );

    // OrbitControls
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.target.set(0, 0, 40);

    // TransformControls for cutting disc
    this.cutterAnchor = new THREE.Object3D();
    this.cutterAnchor.visible = false;
    this.scene.add(this.cutterAnchor);

    this.cutterDiscMesh = this._buildCutterDisc(25);
    this.cutterAnchor.add(this.cutterDiscMesh);

    this.transform = new TransformControls(this.camera, this.renderer.domElement);
    this.transform.setSize(0.8);
    this.transform.attach(this.cutterAnchor);
    this.transform.enabled = false;
    this.transformHelper = this.transform.getHelper();
    this.transformHelper.visible = false;
    this.scene.add(this.transformHelper);

    this.transform.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !e.value;
    });
    this.transform.addEventListener('objectChange', () => {
      if (this.cutterAnchor.visible && this.callbacks.onCutterChanged) {
        this.callbacks.onCutterChanged(this.getCutterTransform());
      }
    });

    // Insertion direction arrow for Joint mode
    this.dirArrow = null;
    this.removedOverlay = null;
    this.pendingCutOverlay = null;

    // 2D screen-space swipe line overlay for "一刀划线"
    this.lineOverlay = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    this.lineOverlay.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:12;display:none;';
    this._svgLine = document.createElementNS('http://www.w3.org/2000/svg', 'line');
    this._svgLine.setAttribute('stroke', '#f97316');
    this._svgLine.setAttribute('stroke-width', '3');
    this._svgLine.setAttribute('stroke-dasharray', '7 5');
    this._svgLine.setAttribute('stroke-linecap', 'round');
    this._svgDotA = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    this._svgDotA.setAttribute('r', '5');
    this._svgDotA.setAttribute('fill', '#f97316');
    this._svgDotB = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    this._svgDotB.setAttribute('r', '5');
    this._svgDotB.setAttribute('fill', '#fb923c');
    this.lineOverlay.append(this._svgLine, this._svgDotA, this._svgDotB);
    container.appendChild(this.lineOverlay);

    // Gesture mode: 'orbit' | 'line' | 'ring'
    this.gestureMode = 'orbit';
    this._lineDrag = null;
    this._ringStroke = null;
    this._ringTargetMesh = null;

    // Raycaster for clicking parts / placing cut plane / manual pin hover
    this.raycaster = new THREE.Raycaster();
    this._pointerDown = null;
    this._lastMoveTs = 0;

    const getNDC = (e) => {
      const rect = this.renderer.domElement.getBoundingClientRect();
      return {
        x: e.clientX - rect.left,
        y: e.clientY - rect.top,
        ndc: new THREE.Vector2(
          ((e.clientX - rect.left) / rect.width) * 2 - 1,
          -((e.clientY - rect.top) / rect.height) * 2 + 1,
        ),
        rect,
      };
    };

    this.renderer.domElement.addEventListener('pointerdown', (e) => {
      this._pointerDown = { x: e.clientX, y: e.clientY, button: e.button };
      if (e.button === 0 && this.gestureMode === 'line') {
        const g = getNDC(e);
        this._lineDrag = { x0: g.x, y0: g.y, x1: g.x, y1: g.y, rect: g.rect };
        this._svgLine.setAttribute('x1', g.x);
        this._svgLine.setAttribute('y1', g.y);
        this._svgLine.setAttribute('x2', g.x);
        this._svgLine.setAttribute('y2', g.y);
        this._svgDotA.setAttribute('cx', g.x);
        this._svgDotA.setAttribute('cy', g.y);
        this._svgDotB.setAttribute('cx', g.x);
        this._svgDotB.setAttribute('cy', g.y);
        this.lineOverlay.style.display = 'block';
        this.renderer.domElement.setPointerCapture?.(e.pointerId);
      } else if (e.button === 0 && this.gestureMode === 'ring') {
        const g = getNDC(e);
        this.raycaster.setFromCamera(g.ndc, this.camera);
        const targetList = this._ringTargetMesh && this._ringTargetMesh.visible
          ? [this._ringTargetMesh]
          : this.partsGroup.children.filter((c) => c.visible);
        const hits = this.raycaster.intersectObjects(targetList, false);
        if (hits.length) {
          const hit = hits[0];
          const nrm = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize() : new THREE.Vector3(0, 0, 1);
          this._ringStroke = { mesh: hit.object, pts: [hit.point.clone()], normals: [nrm] };
          this.renderer.domElement.setPointerCapture?.(e.pointerId);
        }
      }
    });

    this.renderer.domElement.addEventListener('pointermove', (e) => {
      if (this._lineDrag) {
        const g = getNDC(e);
        this._lineDrag.x1 = g.x;
        this._lineDrag.y1 = g.y;
        this._svgLine.setAttribute('x2', g.x);
        this._svgLine.setAttribute('y2', g.y);
        this._svgDotB.setAttribute('cx', g.x);
        this._svgDotB.setAttribute('cy', g.y);
        return;
      }

      if (this._ringStroke) {
        const g = getNDC(e);
        this.raycaster.setFromCamera(g.ndc, this.camera);
        const hits = this.raycaster.intersectObject(this._ringStroke.mesh, false);
        if (hits.length) {
          const hit = hits[0];
          const last = this._ringStroke.pts[this._ringStroke.pts.length - 1];
          if (hit.point.distanceToSquared(last) >= 0.36) {
            const nrm = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize() : new THREE.Vector3(0, 0, 1);
            this._ringStroke.pts.push(hit.point.clone());
            this._ringStroke.normals.push(nrm);
            this.callbacks.onRingStrokeUpdate?.(this._ringStroke);
          }
        }
        return;
      }

      if (!this.callbacks.onPointerRay) return;
      const now = performance.now();
      if (now - this._lastMoveTs < 45) return;
      this._lastMoveTs = now;
      const g = getNDC(e);
      this.raycaster.setFromCamera(g.ndc, this.camera);
      this.callbacks.onPointerRay(this.raycaster.ray.clone());
    });

    this.renderer.domElement.addEventListener('pointerup', (e) => {
      if (this._lineDrag) {
        const drag = this._lineDrag;
        this._lineDrag = null;
        this.lineOverlay.style.display = 'none';
        const pxLen = Math.hypot(drag.x1 - drag.x0, drag.y1 - drag.y0);
        if (pxLen >= 18) {
          this._finishLineCut(drag);
        }
        this._pointerDown = null;
        return;
      }

      if (this._ringStroke) {
        const stroke = this._ringStroke;
        this._ringStroke = null;
        if (stroke.pts.length >= 2) {
          this.callbacks.onRingStrokeEnd?.(stroke);
        }
        this._pointerDown = null;
        return;
      }

      if (!this._pointerDown) return;
      const dx = e.clientX - this._pointerDown.x;
      const dy = e.clientY - this._pointerDown.y;
      if (dx * dx + dy * dy > 25) return; // dragged, not clicked
      if (this._pointerDown.button === 0) {
        this._handleClick(e);
      } else if (this._pointerDown.button === 2 && this.callbacks.onRightClick) {
        this.callbacks.onRightClick(e);
      }
    });
    this.renderer.domElement.addEventListener('contextmenu', (e) => e.preventDefault());

    window.addEventListener('resize', () => this.resize());
    this._animate();
  }

  _buildCutterDisc(radius) {
    const group = new THREE.Group();
    const discGeo = new THREE.CircleGeometry(radius, 64);
    const discMat = new THREE.MeshBasicMaterial({
      color: 0xf0883e,
      transparent: true,
      opacity: 0.24,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    group.add(new THREE.Mesh(discGeo, discMat));

    const ringGeo = new THREE.RingGeometry(radius - 0.5, radius, 64);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffa657,
      side: THREE.DoubleSide,
      depthTest: false,
    });
    group.add(new THREE.Mesh(ringGeo, ringMat));

    // Normal indicator arrow (+Z in local anchor space)
    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, 0),
      Math.max(12, radius * 0.45),
      0x39d0d8,
      4,
      2.5,
    );
    group.add(arrow);
    return group;
  }

  setCutterRadius(radius) {
    if (this.cutterDiscMesh) {
      this.cutterAnchor.remove(this.cutterDiscMesh);
      this.cutterDiscMesh.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
    }
    this.cutterDiscMesh = this._buildCutterDisc(radius);
    this.cutterAnchor.add(this.cutterDiscMesh);
  }

  showCutter(center, normal, radius) {
    this.setCutterRadius(radius);
    this.cutterAnchor.position.copy(center);
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      normal.clone().normalize(),
    );
    this.cutterAnchor.quaternion.copy(q);
    this.cutterAnchor.visible = true;
    this.transformHelper.visible = true;
    this.transform.enabled = true;
  }

  hideCutter() {
    this.cutterAnchor.visible = false;
    this.transformHelper.visible = false;
    this.transform.enabled = false;
  }

  setGizmoMode(mode) {
    this.transform.setMode(mode); // 'translate' | 'rotate'
  }

  getCutterTransform() {
    const normal = new THREE.Vector3(0, 0, 1).applyQuaternion(this.cutterAnchor.quaternion).normalize();
    return {
      center: this.cutterAnchor.position.clone(),
      normal,
    };
  }

  showDirectionArrow(origin, dir, length = 32) {
    this.clearDirectionArrow();
    this.dirArrow = new THREE.ArrowHelper(
      dir.clone().normalize(),
      origin.clone(),
      length,
      0x00e676,
      7,
      4,
    );
    this.helpersGroup.add(this.dirArrow);
  }

  clearDirectionArrow() {
    if (this.dirArrow) {
      this.helpersGroup.remove(this.dirArrow);
      this.dirArrow.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
      this.dirArrow = null;
    }
  }

  showRemovedOverlay(geo) {
    this.clearRemovedOverlay();
    if (!geo) return;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf0883e,
      transparent: true,
      opacity: 0.45,
      roughness: 0.4,
      depthWrite: false,
    });
    this.removedOverlay = new THREE.Mesh(geo, mat);
    this.helpersGroup.add(this.removedOverlay);
  }

  setGestureMode(mode, ringTargetMesh = null) {
    this.gestureMode = mode; // 'orbit' | 'line' | 'ring'
    this._ringTargetMesh = ringTargetMesh;
    this._lineDrag = null;
    this._ringStroke = null;
    this.lineOverlay.style.display = 'none';

    if (mode === 'line' || mode === 'ring') {
      // Left button draws cut gesture; right button freely orbits so user can draw back side!
      this.controls.mouseButtons.LEFT = null;
      this.controls.mouseButtons.RIGHT = THREE.MOUSE.ROTATE;
      this.controls.mouseButtons.MIDDLE = THREE.MOUSE.PAN;
      this.renderer.domElement.style.cursor = 'crosshair';
    } else {
      this.controls.mouseButtons.LEFT = THREE.MOUSE.ROTATE;
      this.controls.mouseButtons.RIGHT = THREE.MOUSE.PAN;
      this.controls.mouseButtons.MIDDLE = THREE.MOUSE.DOLLY;
      this.renderer.domElement.style.cursor = 'default';
    }
  }

  _finishLineCut(drag) {
    const { x0, y0, x1, y1, rect } = drag;
    const toNDC = (sx, sy) => new THREE.Vector2((sx / rect.width) * 2 - 1, -(sy / rect.height) * 2 + 1);
    const meshes = this._ringTargetMesh && this._ringTargetMesh.visible
      ? [this._ringTargetMesh]
      : this.partsGroup.children.filter((c) => c.visible);

    // Sample 9 points along the swipe line to find the actual hit on the limb/foot
    let anchor = null;
    let targetMesh = null;
    let bestT = Infinity;
    for (let i = 0; i <= 8; i++) {
      const t = i / 8;
      const sx = x0 + (x1 - x0) * t;
      const sy = y0 + (y1 - y0) * t;
      this.raycaster.setFromCamera(toNDC(sx, sy), this.camera);
      const hits = this.raycaster.intersectObjects(meshes, false);
      if (hits.length) {
        const distMid = Math.abs(t - 0.5);
        if (distMid < bestT) {
          bestT = distMid;
          anchor = hits[0].point.clone();
          targetMesh = hits[0].object;
        }
      }
    }
    if (!anchor) {
      this.callbacks.onLineCut?.({ ok: false, reason: '划线未穿过模型，请直接划过要切的手腕/脚踝' });
      return;
    }

    const camDir = new THREE.Vector3();
    this.camera.getWorldDirection(camDir);
    const viewPlane = new THREE.Plane().setFromNormalAndCoplanarPoint(camDir, anchor);

    this.raycaster.setFromCamera(toNDC(x0, y0), this.camera);
    const pStart3D = new THREE.Vector3();
    this.raycaster.ray.intersectPlane(viewPlane, pStart3D);

    this.raycaster.setFromCamera(toNDC(x1, y1), this.camera);
    const pEnd3D = new THREE.Vector3();
    this.raycaster.ray.intersectPlane(viewPlane, pEnd3D);

    this.callbacks.onLineCut?.({
      ok: true,
      pStart3D,
      pEnd3D,
      camDir,
      anchor,
      targetMesh,
    });
  }

  showContourLoop(points, color = 0xf97316) {
    this.clearContourLoop();
    if (!points || points.length < 2) return;
    const geo = new THREE.BufferGeometry().setFromPoints(points);
    const mat = new THREE.LineBasicMaterial({
      color,
      linewidth: 2,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    const line = new THREE.Line(geo, mat);
    line.renderOrder = 20;
    this.cutPreviewGroup.add(line);
  }

  showMultiContourLoops(worldLoops, color = 0x38bdf8) {
    this.clearContourLoop();
    if (!worldLoops || !worldLoops.length) return;
    const mat = new THREE.LineBasicMaterial({
      color,
      depthTest: false,
      transparent: true,
      opacity: 0.95,
    });
    for (const pts of worldLoops) {
      if (!pts || pts.length < 2) continue;
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const line = new THREE.Line(geo, mat.clone());
      line.renderOrder = 22;
      this.cutPreviewGroup.add(line);
    }
    mat.dispose();
  }

  _buildSliceRect(sizeX, sizeY) {
    const group = new THREE.Group();
    const planeGeo = new THREE.PlaneGeometry(sizeX, sizeY);
    const planeMat = new THREE.MeshBasicMaterial({
      color: 0x0ea5e9,
      transparent: true,
      opacity: 0.16,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    group.add(new THREE.Mesh(planeGeo, planeMat));

    const edgesGeo = new THREE.EdgesGeometry(planeGeo);
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.9,
      depthTest: false,
    });
    const border = new THREE.LineSegments(edgesGeo, edgesMat);
    border.renderOrder = 15;
    group.add(border);

    const arrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 0, 1),
      new THREE.Vector3(0, 0, 0),
      Math.max(12, Math.min(sizeX, sizeY) * 0.25),
      0x00e676,
      4.5,
      2.8,
    );
    group.add(arrow);
    return group;
  }

  showSlicePlane(center, normal, size = 200, showGizmo = true) {
    if (this.cutterDiscMesh) {
      this.cutterAnchor.remove(this.cutterDiscMesh);
      this.cutterDiscMesh.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
    }
    this.cutterDiscMesh = this._buildSliceRect(size, size);
    this.cutterAnchor.add(this.cutterDiscMesh);
    this.cutterAnchor.position.copy(center);
    const q = new THREE.Quaternion().setFromUnitVectors(
      new THREE.Vector3(0, 0, 1),
      normal.clone().normalize(),
    );
    this.cutterAnchor.quaternion.copy(q);
    this.cutterAnchor.visible = true;
    this.transformHelper.visible = showGizmo;
    this.transform.enabled = showGizmo;
  }

  clearContourLoop() {
    while (this.cutPreviewGroup.children.length) {
      const c = this.cutPreviewGroup.children[0];
      this.cutPreviewGroup.remove(c);
      c.geometry?.dispose();
      c.material?.dispose();
    }
  }

  showRingStrokes(strokes = [], circlePts = null) {
    this.clearRingStrokes();
    for (const s of strokes) {
      if (!s.pts || s.pts.length < 2) continue;
      const geo = new THREE.BufferGeometry().setFromPoints(s.pts);
      const mat = new THREE.LineBasicMaterial({ color: 0xef4444, depthTest: false });
      const line = new THREE.Line(geo, mat);
      line.renderOrder = 18;
      this.ringStrokesGroup.add(line);
    }
    if (circlePts && circlePts.length >= 4) {
      const geo = new THREE.BufferGeometry().setFromPoints(circlePts);
      const mat = new THREE.LineDashedMaterial({
        color: 0x0ea5e9,
        dashSize: 1.8,
        gapSize: 1.2,
        depthTest: false,
      });
      const line = new THREE.Line(geo, mat);
      line.computeLineDistances();
      line.renderOrder = 19;
      this.ringStrokesGroup.add(line);
    }
  }

  clearRingStrokes() {
    while (this.ringStrokesGroup.children.length) {
      const c = this.ringStrokesGroup.children[0];
      this.ringStrokesGroup.remove(c);
      c.geometry?.dispose();
      c.material?.dispose();
    }
  }

  showPendingCutOff(geo) {
    this.clearPendingCutOff();
    if (!geo) return;
    const mat = new THREE.MeshStandardMaterial({
      color: 0xf59e0b,
      emissive: 0xd97706,
      emissiveIntensity: 0.25,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.pendingCutOverlay = new THREE.Mesh(geo, mat);
    this.pendingCutOverlay.renderOrder = 10;
    this.helpersGroup.add(this.pendingCutOverlay);
  }

  clearPendingCutOff() {
    if (this.pendingCutOverlay) {
      this.helpersGroup.remove(this.pendingCutOverlay);
      this.pendingCutOverlay.geometry?.dispose();
      this.pendingCutOverlay.material?.dispose();
      this.pendingCutOverlay = null;
    }
  }

  clearRemovedOverlay() {
    if (this.removedOverlay) {
      this.helpersGroup.remove(this.removedOverlay);
      this.removedOverlay.geometry?.dispose();
      this.removedOverlay.material?.dispose();
      this.removedOverlay = null;
    }
  }

  _handleClick(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    const ray = this.raycaster.ray.clone();
    if (this.callbacks.preferPlaneClick?.() && this.callbacks.onPlaneClick) {
      this.callbacks.onPlaneClick(ray);
      return;
    }
    const meshes = this.partsGroup.children.filter((c) => c.visible);
    const hits = this.raycaster.intersectObjects(meshes, false);
    if (hits.length && this.callbacks.onMeshClick) {
      const hit = hits[0];
      const normal = hit.face ? hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize() : new THREE.Vector3(0, 0, 1);
      this.callbacks.onMeshClick({
        mesh: hit.object,
        point: hit.point.clone(),
        normal,
        shiftKey: e.shiftKey,
        ray,
      });
    } else if (this.callbacks.onPlaneClick) {
      this.callbacks.onPlaneClick(ray);
    }
  }

  frameParts(parts) {
    if (!parts.length) return;
    const box = new THREE.Box3();
    for (const m of parts) box.expandByObject(m);
    if (box.isEmpty()) return;

    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const radius = Math.max(15, size.length() * 0.5);

    this.controls.target.copy(center);
    this.camera.position.set(
      center.x + radius * 1.4,
      center.y - radius * 1.9,
      center.z + radius * 1.1,
    );
    this.camera.near = Math.max(0.1, radius * 0.005);
    this.camera.far = Math.max(2000, radius * 30);
    this.camera.updateProjectionMatrix();
    this.controls.update();
  }

  showGhostPins(plans, shape = 'circle') {
    this.clearGhostPins();
    if (!plans || !plans.length) return;
    const segMap = { triangle: 3, square: 4, hex: 6, circle: 28, d_shape: 24 };
    const segs = segMap[shape] || 28;
    const zAxis = new THREE.Vector3(0, 1, 0);

    for (const plan of plans) {
      const len = Math.max(1.2, plan.pegLen || 6);
      const r = plan.r || 1.5;
      const midS = (plan.aEnd + plan.bEnd) * 0.5;
      const pos = plan.point.clone().addScaledVector(plan.axis, midS);
      const quat = new THREE.Quaternion().setFromUnitVectors(zAxis, plan.axis.clone().normalize());

      const group = new THREE.Group();
      group.position.copy(pos);
      group.quaternion.copy(quat);

      // Solid true-scale pin body rendered ALWAYS on top of translucent X-ray shells
      const geo = new THREE.CylinderGeometry(r, r, len, segs);
      const mat = new THREE.MeshBasicMaterial({
        color: 0x00e676,
        transparent: true,
        opacity: 0.92,
        depthTest: false,
        depthWrite: false,
      });
      const pinMesh = new THREE.Mesh(geo, mat);
      pinMesh.renderOrder = 40;
      group.add(pinMesh);

      // High-contrast dark outline edges so pin pops on both light and dark themes
      const edgesGeo = new THREE.EdgesGeometry(geo);
      const edgesMat = new THREE.LineBasicMaterial({
        color: 0x064e3b,
        depthTest: false,
        depthWrite: false,
      });
      const edges = new THREE.LineSegments(edgesGeo, edgesMat);
      edges.renderOrder = 41;
      group.add(edges);

      // Bright halo locator ring at interface center so even small pins on huge models are instantly visible
      const haloR = Math.max(r * 1.8, 3.2);
      const ringGeo = new THREE.RingGeometry(haloR * 0.78, haloR, 32);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x00f0ff,
        side: THREE.DoubleSide,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.9,
      });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.rotation.x = Math.PI / 2;
      ring.renderOrder = 42;
      group.add(ring);

      this.ghostPinsGroup.add(group);
    }
  }

  clearGhostPins() {
    while (this.ghostPinsGroup.children.length) {
      const c = this.ghostPinsGroup.children[0];
      this.ghostPinsGroup.remove(c);
      c.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
    }
  }

  showHoverPin(plan, shape = 'circle') {
    this.clearHoverPin();
    if (!plan) return;
    const segMap = { triangle: 3, square: 4, hex: 6, circle: 28, d_shape: 24 };
    const segs = segMap[shape] || 28;
    const zAxis = new THREE.Vector3(0, 1, 0);
    const len = Math.max(1.2, plan.pegLen || 6);
    const r = plan.r || 1.5;
    const midS = (plan.aEnd + plan.bEnd) * 0.5;
    const pos = plan.point.clone().addScaledVector(plan.axis, midS);
    const quat = new THREE.Quaternion().setFromUnitVectors(zAxis, plan.axis.clone().normalize());

    const group = new THREE.Group();
    group.position.copy(pos);
    group.quaternion.copy(quat);

    // Translucent amber wireframe preview so user clearly distinguishes hover aim from placed solid green pins
    const geo = new THREE.CylinderGeometry(r, r, len, segs);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      transparent: true,
      opacity: 0.28,
      depthTest: false,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 45;
    group.add(mesh);

    const edgesGeo = new THREE.EdgesGeometry(geo);
    const edgesMat = new THREE.LineDashedMaterial({
      color: 0xf59e0b,
      dashSize: 1.5,
      gapSize: 1.0,
      depthTest: false,
      depthWrite: false,
    });
    const edges = new THREE.LineSegments(edgesGeo, edgesMat);
    edges.computeLineDistances();
    edges.renderOrder = 46;
    group.add(edges);

    const haloR = Math.max(r * 1.9, 3.5);
    const ringGeo = new THREE.RingGeometry(haloR * 0.84, haloR, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xfacc15,
      side: THREE.DoubleSide,
      depthTest: false,
      depthWrite: false,
      transparent: true,
      opacity: 0.85,
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.renderOrder = 47;
    group.add(ring);

    this.hoverPinGroup.add(group);
  }

  clearHoverPin() {
    while (this.hoverPinGroup.children.length) {
      const c = this.hoverPinGroup.children[0];
      this.hoverPinGroup.remove(c);
      c.traverse((obj) => {
        obj.geometry?.dispose();
        obj.material?.dispose();
      });
    }
  }

  setTheme(theme) {
    if (this.grid) {
      this.scene.remove(this.grid);
      this.grid.geometry?.dispose();
      this.grid.material?.dispose();
    }
    const isLight = theme === 'light';
    this.grid = new THREE.GridHelper(256, 16, isLight ? 0x94a3b8 : 0x2c3648, isLight ? 0xcbd5e1 : 0x1d2432);
    this.grid.rotation.x = Math.PI / 2;
    this.scene.add(this.grid);
  }

  resize() {
    const w = this.container.clientWidth || 800;
    const h = this.container.clientHeight || 600;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h);
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }
}
