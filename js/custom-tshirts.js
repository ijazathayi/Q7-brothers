import { api, getAuthToken } from './api.js';

const gate = document.getElementById('customGate');
const editor = document.getElementById('customEditor');

const MODEL_URL = './assets/models/tshirt/tshirt.glb';
// The model already faces +Z (chest toward the camera).
const MODEL_FRONT_ROTATION_Y = 0;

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

/* ---------------- 3D T-shirt viewer ---------------- */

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
  const posInput = document.getElementById('designPos');
  const removeBtn = document.getElementById('removeDesign');
  const thumb = document.getElementById('designThumb');
  const nameEl = document.getElementById('designName');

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

  // size: 1 = 100%. offset: -0.5..0.5 moves the print up/down.
  const OFFSET_SCALE = 0.16;
  const design = { texture: null, aspect: 1, size: 1, offset: 0, builtSize: 1, builtOffset: 0, builtChestY: 0 };
  const decalMaterial = new THREE.MeshStandardMaterial({
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -4,
    polygonOffsetUnits: -4,
    roughness: 0.9,
    metalness: 0.0
  });

  let holder = null;
  let modelBounds = null;
  let decalTargets = [];
  let decalMeshes = [];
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

  function clearDecals() {
    for (const m of decalMeshes) {
      if (m.parent) m.parent.remove(m);
      m.geometry.dispose();
    }
    decalMeshes = [];
  }

  // Print width in world units for a size factor. Keep the print inside the shirt body.
  function printWidthFor(factor) {
    const size = modelBounds.getSize(new THREE.Vector3());
    let w = size.x * 0.3 * factor;
    let h = w / design.aspect;
    const maxWidth = size.x * 0.5;
    const maxHeight = size.y * 0.5;
    if (w > maxWidth) { w = maxWidth; h = w / design.aspect; }
    if (h > maxHeight) { h = maxHeight; w = h * design.aspect; }
    return w;
  }

  function buildDecal() {
    clearDecals();
    if (!design.texture || !holder || !modelBounds) return;

    scene.updateMatrixWorld(true);
    const size = modelBounds.getSize(new THREE.Vector3());
    const w = printWidthFor(design.size);
    const h = w / design.aspect;
    const chestY = modelBounds.min.y + size.y * (0.56 + design.offset * OFFSET_SCALE);
    const position = new THREE.Vector3(0, chestY, modelBounds.max.z + 0.001);
    const orientation = new THREE.Euler(0, 0, 0);
    const box = new THREE.Vector3(w, h, Math.max(size.z * 0.5, 0.05));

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
    design.builtSize = design.size;
    design.builtOffset = design.offset;
    design.builtChestY = chestY;
  }

  // Fast preview while a slider moves: scale and shift the built decal without rebuilding it.
  function previewDecal() {
    if (!decalMeshes.length || !modelBounds) return;
    const size = modelBounds.getSize(new THREE.Vector3());
    const builtW = printWidthFor(design.builtSize);
    const f = builtW > 0 ? printWidthFor(design.size) / builtW : 1;
    const dy = (design.offset - design.builtOffset) * size.y * OFFSET_SCALE;
    for (const m of decalMeshes) {
      m.scale.set(f, f, 1);
      m.position.set(0, design.builtChestY * (1 - f) + dy, 0);
    }
  }

  function applyDesignTexture(tex, aspect) {
    if (design.texture) design.texture.dispose();
    design.texture = tex;
    design.aspect = aspect;
    decalMaterial.map = tex;
    decalMaterial.needsUpdate = true;
    buildDecal();
  }

  function clearDesign() {
    clearDecals();
    if (design.texture) design.texture.dispose();
    design.texture = null;
    decalMaterial.map = null;
    decalMaterial.needsUpdate = true;
    controlsBox.classList.add('hidden');
    fileInput.value = '';
    thumb.removeAttribute('src');
    nameEl.textContent = '';
  }

  fileInput.addEventListener('change', () => {
    errorEl.classList.add('hidden');
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      errorEl.textContent = 'Please choose a PNG, JPG or WEBP image.';
      errorEl.classList.remove('hidden');
      fileInput.value = '';
      return;
    }
    if (file.size > 15 * 1024 * 1024) {
      errorEl.textContent = 'This image is too large. Use an image below 15 MB.';
      errorEl.classList.remove('hidden');
      fileInput.value = '';
      return;
    }

    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      if (!img.naturalWidth || !img.naturalHeight) {
        errorEl.textContent = 'This image cannot be read. Try another file.';
        errorEl.classList.remove('hidden');
        return;
      }
      // Draw on a canvas to limit the texture size for smooth 3D updates.
      const maxSide = 1600;
      const ratio = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * ratio));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * ratio));
      canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);

      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
      tex.needsUpdate = true;

      design.size = 1;
      design.offset = 0;
      sizeInput.value = '100';
      sizeVal.textContent = '100%';
      posInput.value = '0';
      thumb.src = canvas.toDataURL('image/png');
      nameEl.textContent = file.name;
      controlsBox.classList.remove('hidden');
      applyDesignTexture(tex, img.naturalWidth / img.naturalHeight);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      errorEl.textContent = 'This image cannot be read. Try another file.';
      errorEl.classList.remove('hidden');
    };
    img.src = url;
  });

  sizeInput.addEventListener('input', () => {
    design.size = Number(sizeInput.value) / 100;
    sizeVal.textContent = `${sizeInput.value}%`;
    previewDecal();
  });

  sizeInput.addEventListener('change', buildDecal);

  posInput.addEventListener('input', () => {
    design.offset = Number(posInput.value) / 100;
    previewDecal();
  });

  posInput.addEventListener('change', buildDecal);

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

  // Load the GLB model.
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
  wrapper.rotation.y = MODEL_FRONT_ROTATION_Y;

  model.traverse((obj) => {
    if (obj.isMesh) {
      obj.material = fabricMat;
      obj.frustumCulled = false;
    }
  });

  // Center the shirt at the origin and scale it to a steady size.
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

  resize();
  resetCamera();
  animate();
  setOverlay('');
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
