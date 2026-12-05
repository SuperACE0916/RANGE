import * as THREE from 'three';
import { GLTFLoader } from './vendor/three/loaders/GLTFLoader.js';

const arenaLayer = 1;
const detailLayer = 2;
const zUp = new THREE.Vector3(0, 0, 1);

function makeRenderer(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  return renderer;
}

function ring(inner, outer, color) {
  return new THREE.Mesh(new THREE.RingGeometry(inner, outer, 64), new THREE.MeshBasicMaterial({
    color, side: THREE.DoubleSide, depthWrite: false,
  }));
}

function groundTexture() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  const image = context.createImageData(size, size);
  let seed = 38457;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = (seed >>> 24) / 255 - 0.5;
      const mottling = Math.cos(x * 2 * Math.PI / size) * Math.sin(y * 4 * Math.PI / size);
      const shade = 239 + 9 * grain + 1.4 * mottling;
      const i = (y * size + x) * 4;
      image.data[i] = image.data[i + 1] = image.data[i + 2] = shade;
      image.data[i + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

function floorMarkings(scene, bounds, obstacleBounds) {
  const [hx, hy] = obstacleBounds;
  const vertices = [];
  for (let x = Math.ceil(-hx / 2) * 2; x < hx; x += 2) vertices.push(x, -hy, 0.002, x, hy, 0.002);
  vertices.push(-hx, 0, 0.002, hx, 0, 0.002);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({
    color: 0x65645e, transparent: true, opacity: 0.22, depthWrite: false,
  }));
  lines.layers.set(arenaLayer);
  scene.add(lines);

  const paint = new THREE.MeshStandardMaterial({ color: 0xe5e5e9, roughness: 0.95 });
  for (const [halfWidth, halfDepth] of [bounds, obstacleBounds]) {
    for (const sign of [-1, 1]) {
      const longEdge = new THREE.Mesh(new THREE.PlaneGeometry(2 * halfWidth, 0.028), paint);
      const shortEdge = new THREE.Mesh(new THREE.PlaneGeometry(0.028, 2 * halfDepth), paint);
      longEdge.position.set(0, sign * halfDepth, 0.004);
      shortEdge.position.set(sign * halfWidth, 0, 0.004);
      for (const edge of [longEdge, shortEdge]) {
        edge.receiveShadow = true;
        edge.layers.set(arenaLayer);
        scene.add(edge);
      }
    }
  }
}

function finishGo2(robot) {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 64;
  const context = canvas.getContext('2d');
  const gradient = context.createLinearGradient(0, 0, 0, canvas.height);
  gradient.addColorStop(0, '#f2f3f6');
  gradient.addColorStop(0.45, '#c1c2c6');
  gradient.addColorStop(0.52, '#777981');
  gradient.addColorStop(1, '#55565a');
  context.fillStyle = gradient;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = '#fafbfc';
  context.fillRect(24, 10, 50, 14);
  const reflection = new THREE.CanvasTexture(canvas);
  reflection.mapping = THREE.EquirectangularReflectionMapping;
  reflection.colorSpace = THREE.SRGBColorSpace;

  const material = (color, roughness, metalness) =>
    new THREE.MeshStandardMaterial({ color, roughness, metalness, envMap: reflection, envMapIntensity: 0.66 });
  const chassis = material(0xa9adb2, 0.42, 0.42);
  const alloy = material(0xc0c4c9, 0.38, 0.4);
  const shank = material(0x858a91, 0.42, 0.35);
  const joint = material(0x383a3f, 0.62, 0.1);
  const sensor = material(0x23262b, 0.33, 0.1);
  const rubber = material(0x242426, 0.86, 0);
  const logo = material(0xe4e6e8, 0.68, 0);
  const finishes = {
    base_mesh_0: chassis, base_mesh_1: logo, base_mesh_2: sensor, base_mesh_3: joint, base_mesh_4: sensor,
    hip_mesh_0: joint, hip_mesh_1: alloy, thigh_mesh_0: joint, thigh_mesh_1: alloy,
    calf_mesh_0: rubber, calf_mesh_1: shank, foot_mesh_0: rubber,
  };
  robot.traverse(object => {
    if (!object.isMesh) return;
    const part = object.name.replace(/^(FL|FR|RL|RR)_/, '');
    object.material = finishes[part] || object.material;
    object.castShadow = true;
    object.receiveShadow = true;
  });
}

function camera() {
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.02, 60);
  cam.up.copy(zUp);
  return cam;
}

export async function createView(arenaCanvas, detailCanvas, { bounds, obstacleBounds, posts, maxObstacles }, robotUrl) {
  const gltf = await new GLTFLoader().loadAsync(robotUrl || new URL('./go2.glb', import.meta.url).href);
  const renderer = makeRenderer(arenaCanvas);
  const detailRenderer = makeRenderer(detailCanvas);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xafb1bc);
  scene.add(new THREE.HemisphereLight(0xf4f5fa, 0xb1b2ba, 1.54));
  const sun = new THREE.DirectionalLight(0xfffefe, 2.2);
  sun.position.set(-3.7, -4.8, 8.4);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  const [hx, hy] = bounds;
  const shadowExtent = Math.hypot(hx, hy) + 1;
  Object.assign(sun.shadow.camera, {
    left: -shadowExtent, right: shadowExtent, top: shadowExtent, bottom: -shadowExtent, near: 0.5, far: 22,
  });
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias = 0.008;
  sun.shadow.bias = -0.00025;
  scene.add(sun);

  const floorMaterial = new THREE.MeshStandardMaterial({ color: 0x9a9ca9, roughness: 0.98 });
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(2 * hx, 2 * hy), floorMaterial);
  floor.receiveShadow = true;
  floor.layers.set(arenaLayer);
  scene.add(floor);

  const [innerWidth, innerDepth] = obstacleBounds.map(halfSize => halfSize * 2);
  const concrete = groundTexture();
  concrete.repeat.set(innerWidth, innerDepth);
  const obstacleFloor = new THREE.Mesh(new THREE.PlaneGeometry(innerWidth, innerDepth),
    new THREE.MeshStandardMaterial({ color: 0xb3b4c0, map: concrete, roughness: 0.98 }));
  obstacleFloor.position.z = 0.001;
  obstacleFloor.receiveShadow = true;
  obstacleFloor.layers.set(arenaLayer);
  scene.add(obstacleFloor);

  const studioFloor = new THREE.Mesh(new THREE.PlaneGeometry(80, 80),
    new THREE.ShadowMaterial({ color: 0x343743, opacity: 0.38 }));
  studioFloor.layers.set(detailLayer);
  studioFloor.receiveShadow = true;
  scene.add(studioFloor);
  floorMarkings(scene, bounds, obstacleBounds);

  const postMaterial = new THREE.MeshStandardMaterial({ color: 0x777777, roughness: 0.85 });
  const capMaterial = new THREE.MeshStandardMaterial({ color: 0xeeefed, roughness: 0.88 });
  const { radius, height: postHeight } = posts[0];
  const bevel = 0.024;
  const profile = [[0, 0], [radius - bevel, 0], [radius, bevel], [radius, postHeight - bevel],
    [radius - bevel, postHeight], [0, postHeight]].map(([r, z]) => new THREE.Vector2(r, z));
  const sides = new THREE.InstancedMesh(new THREE.LatheGeometry(profile, 48).rotateX(Math.PI / 2), postMaterial, maxObstacles);
  const caps = new THREE.InstancedMesh(
    new THREE.CircleGeometry(radius - bevel * 1.5, 48).translate(0, 0, postHeight + 0.001), capMaterial, maxObstacles,
  );
  sides.castShadow = true;
  for (const mesh of [sides, caps]) {
    mesh.count = 0;
    mesh.receiveShadow = true;
    mesh.layers.set(arenaLayer);
    scene.add(mesh);
  }
  const postTransform = new THREE.Matrix4();
  const pickObjects = [floor, sides];

  const robot = gltf.scene;
  finishGo2(robot);
  scene.add(robot);
  const joints = ['FL', 'FR', 'RL', 'RR'].flatMap(leg =>
    ['hip', 'thigh', 'calf'].map(link => robot.getObjectByName(leg + '_' + link)));
  if (joints.some(joint => !joint)) throw new Error('The Go2 visual is missing a joint.');

  const cursor = ring(0.18, 0.202, 0x684632);
  cursor.visible = false;
  cursor.layers.set(arenaLayer);
  scene.add(cursor);

  const target = new THREE.Group();
  target.add(ring(0.249, 0.278, 0xf4eae0), ring(0.204, 0.250, 0xa94f21), ring(0, 0.054, 0xa94f21));
  target.traverse(object => object.layers.set(arenaLayer));
  target.visible = false;
  scene.add(target);

  const trail = new THREE.InstancedMesh(new THREE.CircleGeometry(0.028, 10),
    new THREE.MeshBasicMaterial({ color: 0x475956 }), 768);
  trail.count = 0;
  trail.frustumCulled = false;
  trail.layers.set(arenaLayer);
  scene.add(trail);
  const lastMark = new THREE.Vector2(Infinity, Infinity);
  const trailMatrix = new THREE.Matrix4();

  const overview = camera(), detail = camera();
  overview.layers.enable(arenaLayer);
  detail.layers.enable(detailLayer);
  overview.position.set(-1.15, -6.65, 8.0);
  overview.lookAt(0, 0, 0.12);
  overview.updateMatrixWorld();
  const raycaster = new THREE.Raycaster();
  raycaster.layers.enable(arenaLayer);
  const pointer = new THREE.Vector2();
  const lookAt = new THREE.Vector3();
  scene.updateMatrixWorld(true);

  function resize() {
    const width = arenaCanvas.clientWidth, height = arenaCanvas.clientHeight;
    const dw = detailCanvas.clientWidth, dh = detailCanvas.clientHeight;
    if (!width || !height || !dw || !dh) return;
    renderer.setSize(width, height, false);
    detailRenderer.setSize(dw, dh, false);
    const corners = new THREE.Box3();
    for (const [[halfWidth, halfDepth], z] of [[bounds, 0], [obstacleBounds, postHeight]]) {
      for (const x of [-halfWidth, halfWidth]) for (const y of [-halfDepth, halfDepth]) {
        corners.expandByPoint(new THREE.Vector3(x, y, z).applyMatrix4(overview.matrixWorldInverse));
      }
    }
    const aspect = width / height;
    const halfY = 0.54 * Math.max((corners.max.x - corners.min.x) / aspect, corners.max.y - corners.min.y);
    const midY = (corners.max.y + corners.min.y) / 2;
    overview.left = -halfY * aspect;
    overview.right = halfY * aspect;
    overview.top = midY + halfY;
    overview.bottom = midY - halfY;
    overview.updateProjectionMatrix();
    const detailAspect = dw / dh;
    const detailHalfHeight = Math.max(0.34, 0.51 / detailAspect);
    const detailHalfWidth = detailHalfHeight * detailAspect;
    // Center the close-up on the space swept by the legs during a stride.
    const detailCenterX = 0.035, detailCenterY = -0.025;
    detail.top = detailCenterY + detailHalfHeight;
    detail.bottom = detailCenterY - detailHalfHeight;
    detail.left = detailCenterX - detailHalfWidth;
    detail.right = detailCenterX + detailHalfWidth;
    detail.updateProjectionMatrix();
  }

  return {
    resize,
    setPosts(nextPosts) {
      nextPosts.forEach(({ x, y }, i) => {
        postTransform.makeTranslation(x, y, 0);
        sides.setMatrixAt(i, postTransform);
        caps.setMatrixAt(i, postTransform);
      });
      for (const mesh of [sides, caps]) {
        mesh.count = nextPosts.length;
        mesh.instanceMatrix.needsUpdate = true;
        mesh.computeBoundingSphere();
      }
    },
    render() {
      renderer.render(scene, overview);
      detailRenderer.render(scene, detail);
    },
    pose(q, trace) {
      robot.position.fromArray(q);
      robot.quaternion.set(q[4], q[5], q[6], q[3]);
      joints.forEach((joint, i) => { joint.rotation[i % 3 === 0 ? 'x' : 'y'] = q[i + 7]; });
      if (trace && trail.count < 768 && Math.hypot(q[0] - lastMark.x, q[1] - lastMark.y) >= 0.08) {
        trail.setMatrixAt(trail.count++, trailMatrix.makeTranslation(q[0], q[1], 0.008));
        trail.instanceMatrix.needsUpdate = true;
        lastMark.set(q[0], q[1]);
      }
      const yaw = Math.atan2(2 * (q[3] * q[6] + q[4] * q[5]), 1 - 2 * (q[5] ** 2 + q[6] ** 2));
      lookAt.set(q[0], q[1], q[2] * 0.72);
      detail.position.set(1.03, -1.65, 0.67).applyAxisAngle(zUp, yaw).add(lookAt);
      detail.lookAt(lookAt);
    },
    setGoal(point) {
      target.visible = Boolean(point);
      if (point) target.position.set(point[0], point[1], 0.012);
      trail.count = 0;
      lastMark.set(Infinity, Infinity);
    },
    aim(point) {
      cursor.visible = Boolean(point);
      if (point) cursor.position.set(point[0], point[1], 0.015);
    },
    pick(clientX, clientY) {
      const rect = arenaCanvas.getBoundingClientRect();
      pointer.set(2 * (clientX - rect.left) / rect.width - 1, 1 - 2 * (clientY - rect.top) / rect.height);
      raycaster.setFromCamera(pointer, overview);
      const [hit] = raycaster.intersectObjects(pickObjects, false);
      return hit && hit.object === floor ? [hit.point.x, hit.point.y] : null;
    },
  };
}
