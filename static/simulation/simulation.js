(() => {
  const root = document.getElementById('interactive-simulation');
  const scriptUrl = document.currentScript.src;
  const arena = document.getElementById('sim-arena');
  const robot = document.getElementById('sim-robot');
  const message = document.getElementById('sim-status');
  const distance = document.getElementById('sim-distance');
  const speed = document.getElementById('sim-speed');
  const newLayout = document.getElementById('sim-new-layout');
  const reset = document.getElementById('sim-reset');
  const retry = document.getElementById('sim-retry');
  const obstacleSlider = document.getElementById('sim-obstacles');
  const obstacleCount = document.getElementById('sim-obstacle-count');
  const pendingMarker = document.getElementById('sim-pending');
  const captions = {
    loading: 'Loading MuJoCo…',
    idle: 'Ready to navigate.',
    running: 'Navigating to the goal…',
    arrived: 'Goal reached. Resetting…',
    timeout: 'Time limit reached. Reset to choose another goal.',
    configuring: 'Updating obstacles…',
    resetting: 'Returning to the starting point…',
    collision: 'Obstacle collision. Resetting…',
    fallen: 'Go2 lost its footing. Resetting…',
    'out-of-bounds': 'Go2 left the arena. Resetting…',
  };
  const resetCaptions = {
    arrived: 'Goal reached. Go2 returned to the starting point.',
    collision: 'Obstacle collision. Go2 returned to the starting point.',
    fallen: 'Go2 was reset after losing its footing.',
    'out-of-bounds': 'Go2 was reset after leaving the arena.',
  };
  const lockedStates = new Set(['loading', 'configuring', 'resetting']);
  let view, worker, course, pose, aim, queuedGoal, offlineAssets;
  let state = 'waiting', revision = 0, busy = false, visible = false;
  let frame = 0, lastTime = 0, elapsed = 0, dirty = true;

  function status(text) {
    if (message.textContent !== text) message.textContent = text;
  }

  function setState(next) {
    state = next;
    root.dataset.state = next;
    status(captions[next]);
    reset.disabled = lockedStates.has(next);
    newLayout.disabled = next !== 'idle';
    obstacleSlider.disabled = next !== 'idle' && next !== 'configuring';
  }

  function canSetGoal() {
    return view && state === 'idle';
  }

  function schedule() {
    if (view && visible && !document.hidden && !frame) frame = requestAnimationFrame(draw);
  }

  function draw(now) {
    frame = 0;
    if (!visible || document.hidden) return;
    if (state === 'running') {
      elapsed = Math.min(80, elapsed + (lastTime ? now - lastTime : 0));
      const count = Math.floor(elapsed / 20);
      if (count && !busy) {
        elapsed -= count * 20;
        busy = true;
        worker.postMessage({ type: 'step', count, revision });
      }
      lastTime = now;
      schedule();
    }
    if (dirty) {
      view.render();
      dirty = false;
    }
  }

  function redraw() {
    dirty = true;
    schedule();
  }

  function receive(data) {
    if (data.revision !== revision) return;
    busy = false;
    pose = data.pose;
    if (data.posts) {
      course.posts = data.posts;
      view.setPosts(data.posts);
    }
    if (data.state === 'idle') {
      aim = null;
      view.aim(null);
      view.setGoal(null);
    }
    if (data.state !== state) setState(data.state);
    if (data.resetReason) status(resetCaptions[data.resetReason]);
    view.pose(pose, Boolean(data.goal));
    distance.textContent = data.goal ? Math.hypot(pose[0] - data.goal[0], pose[1] - data.goal[1]).toFixed(2) : '—';
    speed.textContent = data.speed.toFixed(2);
    redraw();
  }

  function failed(error) {
    const hadStarted = state !== 'loading';
    worker?.terminate();
    worker = null;
    busy = false;
    queuedGoal = null;
    pendingMarker.hidden = true;
    state = root.dataset.state = 'error';
    reset.disabled = newLayout.disabled = obstacleSlider.disabled = true;
    retry.hidden = false;
    if (/webgl/i.test(error.message || String(error))) {
      status('The 3D view needs WebGL. Enable browser graphics acceleration and retry.');
    } else {
      status(hadStarted ? 'Simulation interrupted. Retry to reload it.' : 'Could not load the simulation assets. Retry to reload them.');
    }
    console.error('RANGE simulation', error);
  }

  function offlineWorkerEntry() {
    // A file-origin worker must create its module URL in its own context.
    self.onmessage = async ({ data: { program, ...request } }) => {
      const url = URL.createObjectURL(program);
      try {
        await import(url);
        self.onmessage({ data: request });
      } catch (error) {
        self.postMessage({ type: 'error', message: error.message || String(error) });
      } finally {
        URL.revokeObjectURL(url);
      }
    };
  }

  async function readOfflineAssets() {
    // A local document can read a classic script as well as Blob URLs it creates.
    const packed = await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('./offline-assets.js', scriptUrl);
      script.onload = () => {
        const assets = window.rangeOfflineAssets;
        delete window.rangeOfflineAssets;
        script.remove();
        if (assets) resolve(assets);
        else reject(new Error('The offline simulation assets are missing.'));
      };
      script.onerror = () => {
        script.remove();
        reject(new Error('Could not read the offline simulation assets.'));
      };
      document.head.append(script);
    });
    const blobs = await Promise.all(Object.entries(packed).map(async ([name, [type, encoded]]) => {
      const binary = atob(encoded);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
      const buffer = await new Response(decoded).arrayBuffer();
      return [name, new Blob([buffer], { type })];
    }));
    const { scene, robot, worker: program, ...physics } = Object.fromEntries(blobs);
    const workerEntry = new Blob(['(', offlineWorkerEntry.toString(), ')();'], { type: 'text/javascript' });
    return {
      scene: URL.createObjectURL(scene),
      robot: URL.createObjectURL(robot),
      worker: URL.createObjectURL(workerEntry),
      physics,
      program,
    };
  }

  async function start() {
    if (state === 'loading') return;
    setState('loading');
    retry.hidden = reset.hidden = newLayout.hidden = true;
    revision = 0;
    try {
      if (location.protocol === 'file:' && !offlineAssets) offlineAssets = await readOfflineAssets();
      worker = offlineAssets
        ? new Worker(offlineAssets.worker)
        : new Worker(new URL('./policy-worker.js', scriptUrl), { type: 'module' });
      const ready = new Promise((resolve, reject) => {
        worker.onerror = event => reject(new Error(event.message || 'Could not load the simulation worker.'));
        worker.onmessage = ({ data }) => {
          if (data.type === 'ready') resolve(data);
          if (data.type === 'error') reject(new Error(data.message));
        };
        const init = { type: 'init', obstacleCount: obstacleSlider.valueAsNumber };
        worker.postMessage(offlineAssets ? { ...init, program: offlineAssets.program, assets: offlineAssets.physics } : init);
      });
      const [sceneModule, initial] = await Promise.all([import(offlineAssets?.scene || './scene.js'), ready]);
      course = initial;
      if (!view) {
        view = await sceneModule.createView(arena, robot, course, offlineAssets?.robot);
        const resize = new ResizeObserver(() => { view.resize(); redraw(); });
        resize.observe(arena);
        resize.observe(robot);
      }
      reset.hidden = newLayout.hidden = false;
      view.resize();
      worker.onerror = failed;
      worker.onmessage = ({ data }) => data.type === 'error' ? failed(data.message) : receive(data);
      receive(initial);
      if (queuedGoal) {
        const [x, y] = queuedGoal;
        const rect = arena.getBoundingClientRect();
        queuedGoal = null;
        pendingMarker.hidden = true;
        goal(view.pick(rect.left + x * rect.width, rect.top + y * rect.height));
      }
    } catch (error) {
      failed(error);
    }
  }

  function openFloor(point) {
    return point && point.every((value, axis) => Math.abs(value) <= course.bounds[axis] - 0.12)
      && course.posts.every(post => Math.hypot(point[0] - post.x, point[1] - post.y) > post.radius + 0.22);
  }

  function goal(point) {
    if (!canSetGoal()) return;
    if (!openFloor(point)) {
      status('Choose open floor inside the arena, clear of the posts.');
      return;
    }
    revision++;
    busy = true;
    lastTime = elapsed = 0;
    obstacleSlider.value = obstacleCount.value = course.posts.length;
    view.setGoal(point);
    view.aim(null);
    setState('running');
    worker.postMessage({ type: 'goal', point, revision });
    redraw();
  }

  function startingAim() {
    return pose[0] < 0 ? course.farGoal : course.spawn;
  }

  function restart(command, nextState) {
    revision++;
    busy = true;
    lastTime = elapsed = 0;
    aim = null;
    view.setGoal(null);
    view.aim(null);
    setState(nextState);
    worker.postMessage({ ...command, revision });
    redraw();
  }

  reset.addEventListener('click', () => restart({ type: 'reset' }, 'resetting'));
  newLayout.addEventListener('click', () => {
    if (newLayout.disabled) return;
    restart({ type: 'configure', obstacleCount: obstacleSlider.valueAsNumber, regenerateLayout: true }, 'configuring');
  });
  obstacleSlider.addEventListener('input', () => {
    if (!obstacleSlider.disabled) obstacleCount.value = obstacleSlider.value;
  });
  obstacleSlider.addEventListener('change', () => {
    if (obstacleSlider.disabled) return;
    const count = obstacleSlider.valueAsNumber;
    if (state === 'configuring' || count !== course.posts.length) {
      restart({ type: 'configure', obstacleCount: count }, 'configuring');
    }
  });
  retry.addEventListener('click', start);
  arena.addEventListener('click', event => {
    if (state === 'loading') {
      if (queuedGoal) return;
      const rect = arena.getBoundingClientRect();
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      queuedGoal = [x, y];
      pendingMarker.style.left = x * 100 + '%';
      pendingMarker.style.top = y * 100 + '%';
      pendingMarker.hidden = false;
      status('Goal selected. Loading MuJoCo…');
    } else if (canSetGoal()) {
      goal(view.pick(event.clientX, event.clientY));
    }
  });
  arena.addEventListener('pointermove', event => {
    if (!canSetGoal() || event.pointerType === 'touch') return;
    const point = view.pick(event.clientX, event.clientY);
    view.aim(openFloor(point) ? point : null);
    redraw();
  });
  function clearAim() {
    view?.aim(null);
    aim = null;
    redraw();
  }
  arena.addEventListener('pointerleave', clearAim);
  arena.addEventListener('blur', clearAim);
  arena.addEventListener('focus', () => {
    if (!canSetGoal() || !arena.matches(':focus-visible')) return;
    aim = startingAim();
    view.aim(aim);
    redraw();
  });
  const arrows = { ArrowLeft: [-0.25, 0], ArrowRight: [0.25, 0], ArrowUp: [0, 0.25], ArrowDown: [0, -0.25] };
  arena.addEventListener('keydown', event => {
    if (!canSetGoal()) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      goal(aim || startingAim());
    } else if (Object.hasOwn(arrows, event.key)) {
      event.preventDefault();
      const offset = arrows[event.key];
      aim = (aim || startingAim()).map((n, i) =>
        Math.max(-course.bounds[i] + 0.13, Math.min(course.bounds[i] - 0.13, n + offset[i])));
      view.aim(aim);
      redraw();
    }
  });

  const visibility = new IntersectionObserver(entries => {
    visible = entries.at(-1).isIntersecting;
    lastTime = elapsed = 0;
    if (visible) redraw();
  });
  visibility.observe(arena);
  document.addEventListener('visibilitychange', () => { lastTime = elapsed = 0; schedule(); });
  start();
})();
