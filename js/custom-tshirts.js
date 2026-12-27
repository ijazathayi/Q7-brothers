import { api, getAuthToken } from './api.js';

const gate = document.getElementById('customGate');
const editor = document.getElementById('customEditor');

const MODEL_URL = './assets/models/tshirt/tshirt.glb';

// Print area on the shirt, as a fraction of the shirt size (front and back).
const PRINT_W = 0.38;
const PRINT_H = 0.42;
const PRINT_CENTER_Y = 0.56;
// Default sticker width as a fraction of the print area width.
const STICKER_BASE = 0.55;
// Width of the design texture in pixels.
const LAYOUT_W = 1024;

function esc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function hasStaffRole(user) {
  const roles = String(user?.role || '').split(',').map(r => r.trim().toLowerCase());
  return roles.includes('admin') || roles.includes('developer');
}

function renderLocked(message) {
  editor.classList.add('hidden');
  gate.classList.remove('hidden');
  gate.innerHTML = `
    <span class="eyebrow">STAFF ONLY</span>
    <h1 class="section-title">Custom T-Shirts Editor</h1>
    <p class="custom-copy">${esc(message)}</p>
    <div class="about-actions">
      <a href="./account.html" class="btn-gold">Sign In</a>
      <a href="./index.html" class="btn-outline">Back to Store</a>
    </div>
  `;
}

async function renderEditor() {
  gate.classList.add('hidden');
  editor.classList.remove('hidden');
  await startViewer();
}

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

/* ---------------- 3D T-shirt viewer + 2D design editor ---------------- */

async function startViewer() {
  const THREE = await import('three');
  const { OrbitControls } = await import('three/addons/controls/OrbitControls.js');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { DecalGeometry } = await import('three/addons/geometries/DecalGeometry.js');

  const stage = document.getElementById('stageCanvas');
  const overlay = document.getElementById('stageOverlay');
  const overlayText = document.getElementById('stageOverlayText');
  const spinToggle = document.getElementById('spinToggle');
  const resetView = document.getElementById('resetView');
  const fileInput = document.getElementById('designFile');
  const errorEl = document.getElementById('designError');
  const controlsBox = document.getElementById('designControls');
  const sizeInput = document.getElementById('designSize');
  const sizeVal = document.getElementById('designSizeVal');
  const removeBtn = document.getElementById('removeDesign');
  const thumb = document.getElementById('designThumb');
  const nameEl = document.getElementById('designName');
  const designStage = document.getElementById('designStage');
  const designArea = document.getElementById('designArea');
  const sticker = document.getElementById('designSticker');
  const stickerImg = document.getElementById('designStickerImg');
  const emptyEl = document.getElementById('designEmpty');
  const designTarget = document.getElementById('designTarget');
  const tabs = [document.getElementById('tabFront'), document.getElementById('tabBack')];
  const SIDES = ['front', 'back'];

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  stage.prepend(renderer.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, 1, 0.01, 100);
  camera.position.set(0, 0.1, 5);

  scene.add(new THREE.HemisphereLight(0xffffff, 0x2a2a33, 1.35));
  const keyLight = new THREE.DirectionalLight(0xffffff, 2.4);
  keyLight.position.set(2.5, 3.5, 5);
  scene.add(keyLight);
  const fillLight = new THREE.DirectionalLight(0xffffff, 1.1);
  fillLight.position.set(-4, 1, 2.5);
  scene.add(fillLight);
  const rimLight = new THREE.DirectionalLight(0xffffff, 1.0);
  rimLight.position.set(0, 2, -5);
  scene.add(rimLight);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.rotateSpeed = 0.9;
  controls.zoomSpeed = 0.8;
  controls.autoRotate = true;
  controls.autoRotateSpeed = 1.8;
  controls.minPolarAngle = Math.PI * 0.22;
  controls.maxPolarAngle = Math.PI * 0.66;

  // Shared fabric material (the GLB has one plain material for the whole shirt).
  const fabricMat = new THREE.MeshStandardMaterial({
    color: 0xe4e4e8,
    roughness: 0.92,
    metalness: 0.0,
    side: THREE.DoubleSide
  });

  // Each side of the shirt has a 2D layout canvas. The canvas is the texture of
  // one decal that covers the whole print area of that side, so moving the
  // sticker on the 2D editor updates the shirt at once, with no rebuild.
  function emptyDesign() {
    return { img: null, url: '', fileName: '', aspect: 1, size: 1, cx: 0.5, cy: 0.5, wFrac: 0, hFrac: 0 };
  }
  const designs = { front: emptyDesign(), back: emptyDesign() };
  let activeSide = 'front';
  const printSides = {
    front: { canvas: document.createElement('canvas'), texture: null, material: null },
    back: { canvas: document.createElement('canvas'), texture: null, material: null }
  };
  for (const s of SIDES) printSides[s].canvas.width = LAYOUT_W;
  let printAspect = 0.87;

  let holder = null;
  let modelBounds = null;
  let decalTargets = [];
  let decalBuilt = false;
  let baseDistance = 5;

  function setOverlay(text) {
    if (!text) {
      overlay.classList.add('hidden');
      return;
    }
    overlayText.textContent = text;
    overlay.classList.remove('hidden');
  }

  function resize() {
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;

    if (modelBounds) {
      const sphere = modelBounds.getBoundingSphere(new THREE.Sphere());
      const vFov = THREE.MathUtils.degToRad(camera.fov);
      const hFov = 2 * Math.atan(Math.tan(vFov / 2) * camera.aspect);
      baseDistance = Math.max(sphere.radius / Math.sin(vFov / 2), sphere.radius / Math.sin(hFov / 2)) * 0.98;
      controls.minDistance = baseDistance * 0.55;
      controls.maxDistance = baseDistance * 1.9;
      const dir = camera.position.clone().sub(controls.target);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0.05, 1);
      dir.normalize();
      camera.position.copy(controls.target).addScaledVector(dir, baseDistance);
    }
    camera.updateProjectionMatrix();
  }

  // Turn the 3D shirt to show the side that is being edited.
  function faceSide(side) {
    if (!modelBounds) return;
    controls.target.set(0, 0, 0);
    camera.position.set(0, 0, side === 'back' ? -baseDistance : baseDistance);
    controls.update();
  }

  function resetCamera() {
    controls.target.set(0, 0, 0);
    camera.position.set(0, 0, activeSide === 'back' ? -baseDistance : baseDistance);
    controls.update();
  }

  /* ----- Print-area decals on the 3D shirt (built once) ----- */

  function setupPrintSides() {
    const size = modelBounds.getSize(new THREE.Vector3());
    printAspect = (size.x * PRINT_W) / (size.y * PRINT_H);
    const hPx = Math.round(LAYOUT_W / printAspect);
    for (const sideKey of SIDES) {
      const side = printSides[sideKey];
      side.canvas.height = hPx;
      const tex = new THREE.CanvasTexture(side.canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      side.texture = tex;
      side.material = new THREE.MeshStandardMaterial({
        map: tex,
        transparent: true,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -4,
        polygonOffsetUnits: -4,
        roughness: 0.9,
        metalness: 0.0
      });
    }
  }

  function ensurePrintDecals() {
    if (decalBuilt || !modelBounds) return;
    scene.updateMatrixWorld(true);

    const size = modelBounds.getSize(new THREE.Vector3());
    const printW = size.x * PRINT_W;
    const printH = size.y * PRINT_H;
    const chestY = modelBounds.min.y + size.y * PRINT_CENTER_Y;
    const depth = Math.max(size.z * 0.5, 0.05);

    const configs = [
      { side: 'front', z: modelBounds.max.z + 0.001, rotY: 0 },
      { side: 'back', z: modelBounds.min.z - 0.001, rotY: Math.PI }
    ];

    for (const cfg of configs) {
      const position = new THREE.Vector3(0, chestY, cfg.z);
      const orientation = new THREE.Euler(0, cfg.rotY, 0);
      const box = new THREE.Vector3(printW, printH, depth);
      for (const mesh of decalTargets) {
        const geo = new DecalGeometry(mesh, position, orientation, box);
        if (!geo.attributes.position || geo.attributes.position.count === 0) {
          geo.dispose();
          continue;
        }
        // DecalGeometry outputs vertices in world space, so the decal goes on the scene.
        const decal = new THREE.Mesh(geo, printSides[cfg.side].material);
        decal.renderOrder = 2;
        decal.frustumCulled = false;
        scene.add(decal);
      }
    }
    decalBuilt = true;
    redrawLayout('front');
    redrawLayout('back');
  }

  /* ----- 2D editor: sticker placement ----- */

  function applyStickerSize(sideKey) {
    const d = designs[sideKey];
    const aspect = d.aspect || 1;
    let w = STICKER_BASE * d.size;
    let h = w * printAspect / aspect;
    const m = Math.max(w, h);
    if (m > 1) {
      w /= m;
      h /= m;
    }
    d.wFrac = w;
    d.hFrac = h;
    d.cx = clamp(d.cx, w / 2, 1 - w / 2);
    d.cy = clamp(d.cy, h / 2, 1 - h / 2);
  }

  function updateSticker() {
    const d = designs[activeSide];
    if (!d.img) return;
    sticker.style.width = `${d.wFrac * 100}%`;
    sticker.style.left = `${d.cx * 100}%`;
    sticker.style.top = `${d.cy * 100}%`;
  }

  function redrawLayout(sideKey) {
    const ps = printSides[sideKey];
    const d = designs[sideKey];
    const ctx = ps.canvas.getContext('2d');
    ctx.clearRect(0, 0, ps.canvas.width, ps.canvas.height);
    if (d.img) {
      const W = ps.canvas.width;
      const H = ps.canvas.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        d.img,
        (d.cx - d.wFrac / 2) * W,
        (d.cy - d.hFrac / 2) * H,
        d.wFrac * W,
        d.hFrac * H
      );
    }
    if (ps.texture) ps.texture.needsUpdate = true;
  }

  // Update tabs, the 2D shirt picture, the sticker and the right panel to match the active side.
  function syncUI() {
    for (const tab of tabs) {
      const sideKey = tab.dataset.side;
      const on = sideKey === activeSide;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.classList.toggle('has-design', !!designs[sideKey].img);
    }
    designStage.classList.toggle('side-back', activeSide === 'back');
    designTarget.textContent = activeSide === 'back' ? 'Back' : 'Front';

    const d = designs[activeSide];
    if (d.img) {
      if (stickerImg.getAttribute('src') !== d.url) stickerImg.src = d.url;
      emptyEl.classList.add('hidden');
      sticker.classList.remove('hidden');
      updateSticker();
      controlsBox.classList.remove('hidden');
      thumb.src = d.url;
      nameEl.textContent = d.fileName;
      const pct = Math.round(d.size * 100);
      sizeInput.value = String(pct);
      sizeVal.textContent = `${pct}%`;
    } else {
      sticker.classList.add('hidden');
      stickerImg.removeAttribute('src');
      emptyEl.classList.remove('hidden');
      emptyEl.textContent = 'Add an image';
      controlsBox.classList.add('hidden');
      thumb.removeAttribute('src');
      nameEl.textContent = '';
      sizeInput.value = '100';
      sizeVal.textContent = '100%';
    }
  }

  function refreshDesign(sideKey) {
    applyStickerSize(sideKey);
    redrawLayout(sideKey);
    syncUI();
  }

  function switchSide(sideKey) {
    if (sideKey === activeSide) return;
    activeSide = sideKey;
    if (designs[sideKey].img) {
      ensurePrintDecals();
      applyStickerSize(sideKey);
      redrawLayout(sideKey);
    }
    syncUI();
    faceSide(sideKey);
    controls.autoRotate = false;
    spinToggle.textContent = 'Start Rotation';
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => switchSide(tab.dataset.side));
  }

  // Drag the sticker inside the print area.
  let drag = null;

  sticker.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (!designs[activeSide].img) return;
    e.preventDefault();
    const rect = designArea.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const d = designs[activeSide];
    drag = {
      id: e.pointerId,
      rect,
      // Pointer offset from the sticker center, in print area fractions.
      dx: (e.clientX - rect.left) / rect.width - d.cx,
      dy: (e.clientY - rect.top) / rect.height - d.cy
    };
    try { sticker.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    sticker.classList.add('dragging');
  });

  sticker.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const r = drag.rect;
    const d = designs[activeSide];
    d.cx = (e.clientX - r.left) / r.width - drag.dx;
    d.cy = (e.clientY - r.top) / r.height - drag.dy;
    applyStickerSize(activeSide);
    updateSticker();
    redrawLayout(activeSide);
  });

  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    drag = null;
    sticker.classList.remove('dragging');
  }

  sticker.addEventListener('pointerup', endDrag);
  sticker.addEventListener('pointercancel', endDrag);
  sticker.addEventListener('lostpointercapture', endDrag);

  /* ----- Upload / size / remove (for the active side) ----- */

  function showError(text) {
    errorEl.textContent = text;
    errorEl.classList.remove('hidden');
  }

  function clearDesign(sideKey) {
    const d = designs[sideKey];
    if (d.url) URL.revokeObjectURL(d.url);
    Object.assign(d, emptyDesign());
    redrawLayout(sideKey);
    fileInput.value = '';
    errorEl.classList.add('hidden');
    refreshDesign(sideKey);
  }

  fileInput.addEventListener('change', () => {
    errorEl.classList.add('hidden');
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      showError('Please choose a PNG, JPG or WEBP image.');
      fileInput.value = '';
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      showError('This image is too large. Use an image below 15 MB.');
      fileInput.value = '';
      return;
    }

    // The image goes on the side that is open in the editor now.
    const sideKey = activeSide;
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        showError('This image cannot be read. Try another file.');
        return;
      }
      const d = designs[sideKey];
      if (d.url) URL.revokeObjectURL(d.url);
      d.img = img;
      d.url = url;
      d.fileName = file.name;
      d.aspect = img.naturalWidth / img.naturalHeight;
      d.size = 1;
      d.cx = 0.5;
      d.cy = 0.5;
      fileInput.value = '';
      ensurePrintDecals();
      refreshDesign(sideKey);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showError('This image cannot be read. Try another file.');
    };
    img.src = url;
  });

  sizeInput.addEventListener('input', () => {
    const d = designs[activeSide];
    if (!d.img) return;
    d.size = Number(sizeInput.value) / 100;
    sizeVal.textContent = `${sizeInput.value}%`;
    applyStickerSize(activeSide);
    updateSticker();
    redrawLayout(activeSide);
  });

  removeBtn.addEventListener('click', () => clearDesign(activeSide));

  spinToggle.addEventListener('click', () => {
    controls.autoRotate = !controls.autoRotate;
    spinToggle.textContent = controls.autoRotate ? 'Pause Rotation' : 'Start Rotation';
  });

  resetView.addEventListener('click', resetCamera);

  if (window.ResizeObserver) {
    new ResizeObserver(resize).observe(stage);
  } else {
    window.addEventListener('resize', resize);
  }

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }

  syncUI();

  /* ----- Load the GLB model ----- */

  const loader = new GLTFLoader();
  let gltf;
  try {
    gltf = await new Promise((resolve, reject) => {
      loader.load(
        MODEL_URL,
        resolve,
        (evt) => {
          if (evt && evt.total) {
            const pct = Math.min(100, Math.round((evt.loaded / evt.total) * 100));
            overlayText.textContent = `Loading 3D T-shirt... ${pct}%`;
          }
        },
        reject
      );
    });
  } catch (err) {
    console.error('3D model load failed', err);
    setOverlay('The 3D T-shirt could not load. Refresh the page and try again.');
    return;
  }

  const model = gltf.scene;
  const wrapper = new THREE.Group();
  wrapper.add(model);

  model.traverse((obj) => {
    if (obj.isMesh) {
      obj.material = fabricMat;
      obj.frustumCulled = false;
    }
  });

  // The model already faces +Z (chest toward the camera). Center it at the
  // origin and scale it to a steady size.
  wrapper.updateMatrixWorld(true);
  const rawBox = new THREE.Box3().setFromObject(wrapper);
  const rawCenter = rawBox.getCenter(new THREE.Vector3());
  const rawSize = rawBox.getSize(new THREE.Vector3());
  model.position.sub(rawCenter);

  holder = new THREE.Group();
  holder.add(wrapper);
  const maxDim = Math.max(rawSize.x, rawSize.y, rawSize.z) || 1;
  holder.scale.setScalar(2 / maxDim);
  scene.add(holder);
  scene.updateMatrixWorld(true);

  modelBounds = new THREE.Box3().setFromObject(holder);

  decalTargets = [];
  model.traverse((obj) => {
    if (obj.isMesh && obj.geometry && obj.geometry.attributes.position && obj.geometry.attributes.normal) {
      decalTargets.push(obj);
    }
  });

  setupPrintSides();
  for (const sideKey of SIDES) applyStickerSize(sideKey);

  resize();
  resetCamera();
  animate();
  setOverlay('');

  // If the user picked an image while the model was loading, show it now.
  if (designs.front.img || designs.back.img) {
    ensurePrintDecals();
    refreshDesign(activeSide);
  }
}

async function init() {
  if (!getAuthToken()) {
    renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
    return;
  }
  try {
    const { user } = await api.me();
    if (!hasStaffRole(user)) {
      renderLocked('This page is only for admin and developer accounts.');
      return;
    }
    await renderEditor(user);
  } catch {
    renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
  }
}

init();
