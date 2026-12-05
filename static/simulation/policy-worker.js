import loadMuJoCo from './vendor/mj/mujoco.js';
import * as ort from './vendor/ort/ort.wasm.min.mjs';

const POLICY_DT = 0.02;
const EPISODE_SECONDS = 9;
const FRAME_SIZE = 61;
const RAW_FRAMES = 75;
const STRIDE = 3;
const MIN_OBSTACLES = 20;
const MAX_OBSTACLES = 40;
const MIN_OBSTACLE_SPACING = 1.50;
const OBSTACLE_BOUNDS = [5.5, 5.5];
const POST_RADIUS = 0.4;
const POST_HEIGHT = 1;
const RESET_DELAY_MS = 550;
const resetStates = new Set(['arrived', 'collision', 'fallen', 'out-of-bounds']);
const homeJoint = [0, 0.9, -1.8];
const history = new Float32Array(RAW_FRAMES * FRAME_SIZE);
const sampled = new Float32Array(RAW_FRAMES / STRIDE * FRAME_SIZE);
const lastContact = new Uint8Array(4);
const action = new Float32Array(12);

let mj, model, data, actor, input;
let world, layout, posts, bounds, spawn, farGoal;
let goal, targetYaw, ticks, stationaryTicks, state, revision;
let seedHistory = true;

function makeLayout() {
  const pitch = MIN_OBSTACLE_SPACING + 0.02;
  const [maxX, maxY] = OBSTACLE_BOUNDS.map(halfSize => halfSize - POST_RADIUS - 0.12);
  const columns = Math.floor(maxX / pitch);
  const rows = Math.floor(maxY / pitch);
  const hasClearance = (x, y) => Math.abs(x) <= maxX && Math.abs(y) <= maxY
    && Math.hypot(x - spawn[0], y - spawn[1]) >= 1.75
    && Math.hypot(x - farGoal[0], y - farGoal[1]) >= 1.25;
  const centers = [];
  for (let row = -rows; row <= rows; row++) {
    for (let column = -columns; column <= columns; column++) {
      // Leave room to enter and leave the central part of the course.
      if (row === 0 && column !== 0 && column !== 1) continue;
      const x = column * pitch + (row % 2 === 0 ? 0.08 : -0.08);
      const y = row * pitch;
      if (hasClearance(x, y)) centers.push({ x, y, radius: POST_RADIUS, height: POST_HEIGHT });
    }
  }
  if (centers.length < MAX_OBSTACLES) throw new Error('The arena layout cannot fit 40 obstacles.');

  for (let i = centers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [centers[i], centers[j]] = [centers[j], centers[i]];
  }
  centers.length = MAX_OBSTACLES;

  // Start from a valid packing, then move posts to random valid positions.
  for (let attempt = 0; attempt < 4000; attempt++) {
    const post = centers[Math.floor(Math.random() * centers.length)];
    const relocate = Math.random() < 0.2;
    const dx = 2 * Math.random() - 1;
    const dy = 2 * Math.random() - 1;
    const x = relocate ? dx * maxX : post.x + dx * 0.55;
    const y = relocate ? dy * maxY : post.y + dy * 0.55;
    if (!hasClearance(x, y)) continue;
    if (!centers.every(other => other === post || Math.hypot(x - other.x, y - other.y) >= MIN_OBSTACLE_SPACING)) continue;
    Object.assign(post, { x, y });
  }
  return centers;
}

function configureArena(count, regenerateLayout = false) {
  if (!Number.isInteger(count) || count < MIN_OBSTACLES || count > MAX_OBSTACLES) {
    throw new Error('Choose an obstacle count between 20 and 40.');
  }
  const nextLayout = regenerateLayout ? makeLayout() : layout;
  const nextPosts = nextLayout.slice(0, count);
  const obstacles = nextPosts.map(({ x, y, radius, height }, i) => {
    const name = `post_${i + 1}`;
    const halfHeight = height / 2;
    const position = `${x} ${y} ${halfHeight}`;
    return `<geom name="${name}" type="cylinder" size="${radius} ${halfHeight}" pos="${position}"/>
      <site name="${name}_surface" type="cylinder" size="${radius + 0.005} ${halfHeight + 0.005}" pos="${position}"/>`;
  }).join('\n');
  const contacts = nextPosts.map((_, i) =>
    `<touch name="post_${i + 1}_contact" site="post_${i + 1}_surface"/>`).join('\n');
  const xml = world.replace('<!-- navigation obstacles -->', obstacles)
    .replace('<!-- navigation contacts -->', contacts);
  const nextModel = mj.MjModel.from_xml_string(xml);
  const nextData = new mj.MjData(nextModel);
  data?.delete();
  model.delete();
  model = nextModel;
  data = nextData;
  layout = nextLayout;
  posts = nextPosts;
  reset();
}

async function createActor(assets) {
  ort.env.wasm.numThreads = 1;
  let policy;
  if (assets) {
    ort.env.wasm.wasmPaths = {
      mjs: URL.createObjectURL(assets.ortModule),
      wasm: URL.createObjectURL(assets.ortWasm),
    };
    policy = new Uint8Array(await assets.policy.arrayBuffer());
  } else {
    ort.env.wasm.wasmPaths = new URL('./vendor/ort/', import.meta.url).href;
    policy = new URL('./revise.onnx', import.meta.url).href;
  }
  return ort.InferenceSession.create(policy, { executionProviders: ['wasm'] });
}

async function initialize(assets, count) {
  const xml = assets ? assets.world.text() : fetch(new URL('./go2.xml', import.meta.url)).then(response => {
    if (!response.ok) throw new Error('Could not load the Go2 physics model.');
    return response.text();
  });
  const physics = assets
    ? assets.mujocoWasm.arrayBuffer().then(wasmBinary => loadMuJoCo({ wasmBinary, locateFile: name => name }))
    : loadMuJoCo();
  const [engine, session, scene] = await Promise.all([
    physics,
    createActor(assets),
    xml,
  ]);
  mj = engine;
  actor = session;
  world = scene;
  model = mj.MjModel.from_xml_string(world);
  input = new ort.Tensor('float32', sampled, [1, sampled.length]);
  const floor = mj.mj_name2id(model, mj.mjtObj.mjOBJ_GEOM.value, 'floor');
  bounds = Array.from(model.geom_size.subarray(3 * floor, 3 * floor + 2));
  spawn = Array.from(model.key_qpos.subarray(0, 2));
  farGoal = [OBSTACLE_BOUNDS[0] - 0.95, 0.35];
  configureArena(count, true);
  self.postMessage({
    type: 'ready', posts, bounds, obstacleBounds: OBSTACLE_BOUNDS, spawn, farGoal, maxObstacles: MAX_OBSTACLES, ...snapshot(),
  });
}

function integrate() {
  const q = data.qpos, v = data.qvel, ctrl = data.ctrl;
  // The training PD controller recomputes torque at each of four 5 ms substeps.
  for (let substep = 0; substep < 4; substep++) {
    for (let j = 0; j < 12; j++) {
      ctrl[j] = 40 * (homeJoint[j % 3] + 0.25 * action[j] - q[7 + j]) - v[6 + j];
    }
    mj.mj_step(model, data);
    // The four sole sensors precede the fixed posts' contact sensors in go2.xml.
    if (data.sensordata.subarray(4).some(force => force > 1)) return true;
  }
  return false;
}

function reset() {
  mj.mj_resetDataKeyframe(model, data, 0);
  mj.mj_forward(model, data);
  action.fill(0);
  for (let i = 0; i < 60; i++) integrate(); // Let the neutral stance settle onto the floor.
  lastContact.fill(0);
  seedHistory = true;
  ticks = 0;
  stationaryTicks = 0;
  goal = null;
  state = 'idle';
}

function rangeReading(x, y, angle) {
  const cos = Math.cos(angle), sin = Math.sin(angle);
  let nearest = 6;
  for (const post of posts) {
    const dx = post.x - x, dy = post.y - y;
    const along = cos * dx + sin * dy, across = sin * dx - cos * dy;
    const chord = post.radius ** 2 - across ** 2;
    if (along > 0 && chord >= 0) nearest = Math.min(nearest, along - Math.sqrt(chord));
  }
  return Math.max(0.3, nearest);
}

function observe() {
  // legged_robot_pos.py defines the frame layout. go2_pos_revise.py samples frames 2, 5, …, 74.
  history.copyWithin(0, FRAME_SIZE);
  const frame = history.subarray(history.length - FRAME_SIZE);
  const q = data.qpos, v = data.qvel;
  const [x, y, , w, qx, qy, qz] = q;
  const yaw = Math.atan2(2 * (w * qz + qx * qy), 1 - 2 * (qy * qy + qz * qz));
  const cos = Math.cos(yaw), sin = Math.sin(yaw);
  const dx = goal[0] - x, dy = goal[1] - y;
  for (let foot = 0; foot < 4; foot++) {
    const contact = data.sensordata[foot] > 1;
    frame[foot] = contact || lastContact[foot] ? 1 : -1;
    lastContact[foot] = Number(contact);
  }
  // MuJoCo's free joint expresses angular velocity in the body frame.
  frame.set(v.subarray(3, 6), 4);
  frame[7] = 2 * (w * qy - qx * qz);
  frame[8] = -2 * (w * qx + qy * qz);
  frame[9] = 2 * (qx * qx + qy * qy) - 1;
  frame[10] = cos * dx + sin * dy;
  frame[11] = -sin * dx + cos * dy;
  frame[12] = Math.atan2(Math.sin(targetYaw - yaw), Math.cos(targetYaw - yaw));
  frame[13] = Math.max(0, 1 - ticks * POLICY_DT / EPISODE_SECONDS);
  for (let j = 0; j < 12; j++) {
    frame[14 + j] = q[7 + j] - homeJoint[j % 3];
    frame[26 + j] = 0.2 * v[6 + j];
  }
  frame.set(action, 38);
  for (let ray = 0; ray < 11; ray++) {
    const distance = rangeReading(x + 0.15 * cos, y + 0.15 * sin, yaw + (ray - 5) * Math.PI / 20);
    frame[50 + ray] = Math.log2(distance);
  }
  for (let i = 0; i < FRAME_SIZE; i++) frame[i] = Math.max(-100, Math.min(100, frame[i]));
  if (seedHistory) {
    for (let i = 0; i < RAW_FRAMES - 1; i++) history.set(frame, i * FRAME_SIZE);
    seedHistory = false;
  }
  for (let i = STRIDE - 1, dst = 0; i < RAW_FRAMES; i += STRIDE, dst += FRAME_SIZE) {
    sampled.set(history.subarray(i * FRAME_SIZE, (i + 1) * FRAME_SIZE), dst);
  }
}

async function step() {
  observe();
  const { actions } = await actor.run({ history: input });
  for (let j = 0; j < 12; j++) action[j] = Math.max(-100, Math.min(100, actions.data[j]));
  actions.dispose();
  const hit = integrate();
  ticks++;
  const [x, y, z, , qx, qy] = data.qpos;
  const distance = Math.hypot(x - goal[0], y - goal[1], z);
  const slow = Math.hypot(data.qvel[0], data.qvel[1]) < 0.32;
  stationaryTicks = distance < 0.8 && slow ? stationaryTicks + 1 : 0;
  if (hit) state = 'collision';
  else if (z < 0.13 || 1 - 2 * (qx * qx + qy * qy) < 0.35) state = 'fallen';
  else if (Math.abs(x) > bounds[0] || Math.abs(y) > bounds[1]) state = 'out-of-bounds';
  else if (stationaryTicks >= 5 || (ticks * POLICY_DT >= EPISODE_SECONDS && distance < 0.8)) state = 'arrived';
  else if (ticks * POLICY_DT >= EPISODE_SECONDS) state = 'timeout';
}

function snapshot() {
  // A parked pose can retain residual velocity from settling onto the floor.
  const speed = ticks === 0 ? 0 : Math.hypot(data.qvel[0], data.qvel[1]);
  return { revision, state, goal, pose: Array.from(data.qpos), speed };
}

async function handle(message) {
  if (message.type === 'init') {
    revision = 0;
    await initialize(message.assets, message.obstacleCount);
    return;
  }
  if (message.type === 'configure') {
    revision = message.revision;
    configureArena(message.obstacleCount, message.regenerateLayout);
    self.postMessage({ type: 'state', posts, ...snapshot() });
    return;
  }
  let resetReason;
  if (message.type === 'auto-reset') {
    if (message.revision !== revision || !resetStates.has(state)) return;
    resetReason = state;
    reset();
  } else if (message.type === 'reset') {
    revision = message.revision;
    reset();
  } else if (message.type === 'goal') {
    if (state !== 'idle') return;
    revision = message.revision;
    goal = message.point;
    targetYaw = Math.atan2(goal[1] - data.qpos[1], goal[0] - data.qpos[0]);
    ticks = 0;
    stationaryTicks = 0;
    state = 'running';
  } else if (message.type === 'step') {
    if (message.revision !== revision || state !== 'running') return;
    for (let i = 0; i < message.count && state === 'running'; i++) await step();
    if (resetStates.has(state)) {
      const episodeRevision = revision;
      setTimeout(() => enqueue({ type: 'auto-reset', revision: episodeRevision }), RESET_DELAY_MS);
    }
  }
  self.postMessage({ type: 'state', resetReason, ...snapshot() });
}

// Serialize commands with inference so a click or reset cannot apply an old action to a new run.
let pending = Promise.resolve();
function enqueue(message) {
  pending = pending.then(() => handle(message)).catch(error => {
    self.postMessage({ type: 'error', message: error.message || String(error) });
  });
}
self.onmessage = ({ data: message }) => enqueue(message);
