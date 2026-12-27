import { api, getAuthToken } from './api.js';

const gate = document.getElementById('customGate');
const editor = document.getElementById('customEditor');

const MODEL_URL = './assets/models/tshirt/tshirt.glb';

// Print area on the shirt front, as a fraction of the shirt size.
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
  const designArea = document.getElementById('designArea');
  const sticker = document.getElementById('designSticker');
  const stickerImg = document.getElementById('designStickerImg');
  const emptyEl = document.getElementById('designEmpty');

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

  // The design is drawn on this 2D canvas. The canvas is the texture of one
  // decal that covers the whole print area, so moving the sticker on the 2D
  // editor updates the shirt at once, with no rebuild.
  const layoutCanvas = document.createElement('canvas');
  layoutCanvas.width = LAYOUT_W;
  layoutCanvas.height = Math.round(LAYOUT_W / 0.87);

  const decalMaterial = new THREE.MeshStandardMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.9,
    metalness: 0.0
  });

  // Design state. cx, cy: sticker center as a fraction of the print area.
  // wFrac, hFrac: sticker size as a fraction of the print area.
  const design = { img: null, url: '', aspect: 1, size: 1, cx: 0.5, cy: 0.5, wFrac: 0, hFrac: 0 };
  let printAspect = 0.87;

  let holder = null;
  let modelBounds = null;
  let decalTargets = [];
  let decalMeshes = [];
  let decalBuilt = false;
  let layoutTexture = null;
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

  function resetCamera() {
    controls.target.set(0, 0, 0);
    camera.position.set(0, 0, baseDistance);
    controls.update();
  }

  /* ----- Print-area decal on the 3D shirt (built once) ----- */

  function ensurePrintDecal() {
    if (decalBuilt || !modelBounds) return;
    scene.updateMatrixWorld(true);

    const size = modelBounds.getSize(new THREE.Vector3());
    const printW = size.x * PRINT_W;
    const printH = size.y * PRINT_H;
    printAspect = printW / printH;
    layoutCanvas.height = Math.round(LAYOUT_W / printAspect);
    designArea.style.aspectRatio = String(printAspect);

    layoutTexture = new THREE.CanvasTexture(layoutCanvas);
    layoutTexture.colorSpace = THREE.SRGBColorSpace;
    layoutTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    decalMaterial.map = layoutTexture;
    decalMaterial.needsUpdate = true;

    const chestY = modelBounds.min.y + size.y * PRINT_CENTER_Y;
    const position = new THREE.Vector3(0, chestY, modelBounds.max.z + 0.001);
    const orientation = new THREE.Euler(0, 0, 0);
    const box = new THREE.Vector3(printW, printH, Math.max(size.z * 0.5, 0.05));

    for (const mesh of decalTargets) {
      const geo = new DecalGeometry(mesh, position, orientation, box);
      if (!geo.attributes.position || geo.attributes.position.count === 0) {
        geo.dispose();
        continue;
      }
      // DecalGeometry outputs vertices in world space, so the decal goes on the scene.
      const decal = new THREE.Mesh(geo, decalMaterial);
      decal.renderOrder = 2;
      decal.frustumCulled = false;
      scene.add(decal);
      decalMeshes.push(decal);
    }
    decalBuilt = true;
    redrawLayout();
  }

  /* ----- 2D editor: sticker placement ----- */

  function applyStickerSize() {
    const aspect = design.aspect || 1;
    let w = STICKER_BASE * design.size;
    let h = w * printAspect / aspect;
    const m = Math.max(w, h);
    if (m > 1) {
      w /= m;
      h /= m;
    }
    design.wFrac = w;
    design.hFrac = h;
    design.cx = clamp(design.cx, w / 2, 1 - w / 2);
    design.cy = clamp(design.cy, h / 2, 1 - h / 2);
  }

  function updateSticker() {
    if (!design.img) return;
    emptyEl.classList.add('hidden');
    sticker.classList.remove('hidden');
    sticker.style.width = `${design.wFrac * 100}%`;
    sticker.style.left = `${design.cx * 100}%`;
    sticker.style.top = `${design.cy * 100}%`;
  }

  function redrawLayout() {
    const ctx = layoutCanvas.getContext('2d');
    ctx.clearRect(0, 0, layoutCanvas.width, layoutCanvas.height);
    if (design.img) {
      const W = layoutCanvas.width;
      const H = layoutCanvas.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(
        design.img,
        (design.cx - design.wFrac / 2) * W,
        (design.cy - design.hFrac / 2) * H,
        design.wFrac * W,
        design.hFrac * H
      );
    }
    if (layoutTexture) layoutTexture.needsUpdate = true;
  }

  function refreshDesign() {
    applyStickerSize();
    updateSticker();
    redrawLayout();
  }

  // Drag the sticker inside the print area.
  let drag = null;

  sticker.addEventListener('pointerdown', (e) => {
    if (!design.img) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const rect = designArea.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    drag = {
      id: e.pointerId,
      rect,
      // Pointer offset from the sticker center, in print area fractions.
      dx: (e.clientX - rect.left) / rect.width - design.cx,
      dy: (e.clientY - rect.top) / rect.height - design.cy
    };
    try { sticker.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    sticker.classList.add('dragging');
  });

  sticker.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const r = drag.rect;
    design.cx = (e.clientX - r.left) / r.width - drag.dx;
    design.cy = (e.clientY - r.top) / r.height - drag.dy;
    refreshDesign();
  });

  function endDrag(e) {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    drag = null;
    sticker.classList.remove('dragging');
  }

  sticker.addEventListener('pointerup', endDrag);
  sticker.addEventListener('pointercancel', endDrag);
  sticker.addEventListener('lostpointercapture', endDrag);

  /* ----- Upload / size / remove ----- */

  function showError(text) {
    errorEl.textContent = text;
    errorEl.classList.remove('hidden');
  }

  function clearDesign() {
    if (design.url) URL.revokeObjectURL(design.url);
    design.img = null;
    design.url = '';
    design.aspect = 1;
    design.size = 1;
    design.cx = 0.5;
    design.cy = 0.5;
    design.wFrac = 0;
    design.hFrac = 0;
    redrawLayout();
    sticker.classList.add('hidden');
    stickerImg.removeAttribute('src');
    emptyEl.classList.remove('hidden');
    controlsBox.classList.add('hidden');
    fileInput.value = '';
    thumb.removeAttribute('src');
    nameEl.textContent = '';
    sizeInput.value = '100';
    sizeVal.textContent = '100%';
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

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        URL.revokeObjectURL(url);
        showError('This image cannot be read. Try another file.');
        return;
      }
      if (design.url) URL.revokeObjectURL(design.url);
      design.img = img;
      design.url = url;
      design.aspect = img.naturalWidth / img.naturalHeight;
      design.size = 1;
      design.cx = 0.5;
      design.cy = 0.5;

      stickerImg.src = url;
      thumb.src = url;
      nameEl.textContent = file.name;
      sizeInput.value = '100';
      sizeVal.textContent = '100%';
      controlsBox.classList.remove('hidden');

      ensurePrintDecal();
      refreshDesign();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showError('This image cannot be read. Try another file.');
    };
    img.src = url;
  });

  sizeInput.addEventListener('input', () => {
    design.size = Number(sizeInput.value) / 100;
    sizeVal.textContent = `${sizeInput.value}%`;
    refreshDesign();
  });

  removeBtn.addEventListener('click', clearDesign);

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

  // Match the 2D print area shape with the print area on the 3D shirt.
  {
    const size = modelBounds.getSize(new THREE.Vector3());
    printAspect = (size.x * PRINT_W) / (size.y * PRINT_H);
    designArea.style.aspectRatio = String(printAspect);
  }

  decalTargets = [];
  model.traverse((obj) => {
    if (obj.isMesh && obj.geometry && obj.geometry.attributes.position && obj.geometry.attributes.normal) {
      decalTargets.push(obj);
    }
  });

  resize();
  resetCamera();
  animate();
  setOverlay('');

  // If the user picked an image while the model was loading, show it now.
  if (design.img) {
    ensurePrintDecal();
    refreshDesign();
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
