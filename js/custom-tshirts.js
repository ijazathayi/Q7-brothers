import { api, getAuthToken } from './api.js';

const gate = document.getElementById('customGate');
const editor = document.getElementById('customEditor');

const MODEL_URL = './assets/models/tshirt/tshirt.glb';

// The 2D editor picture is an orthographic front view of the 3D shirt.
// The same world rectangle is the decal area on the 3D shirt, so a place on
// the 2D picture is the same place on the 3D shirt.
const STAGE_ASPECT = 620 / 680; // width / height of the 2D picture
const STAGE_VIEW_W = 2.10; // world width shown in the 2D picture
const STAGE_VIEW_H = STAGE_VIEW_W / STAGE_ASPECT;
// Default image width as a fraction of the stage width.
const STICKER_BASE = 0.2;
// Width of the design texture in pixels.
const LAYOUT_W = 1200;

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

function confirmDesign(frontData, backData) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.72);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px';
    overlay.innerHTML = `
      <div style="background:#14141a;color:#f5f5f7;padding:22px;border-radius:14px;max-width:560px;width:100%;border:1px solid rgba(255,255,255,.12)">
        <h3 style="margin:0 0 8px">Confirm your design</h3>
        <p style="margin:0 0 14px;color:#a1a1aa;font-size:13px">Check the edited images and the 3D T-shirt preview on the page. Is this what you want to buy?</p>
        <div style="display:flex;gap:10px;justify-content:center;margin-bottom:16px;flex-wrap:wrap">
          ${frontData ? `<img src="${frontData}" alt="Front design" style="width:130px;height:144px;object-fit:contain;background:#fff;border-radius:8px" />` : ''}
          ${backData ? `<img src="${backData}" alt="Back design" style="width:130px;height:144px;object-fit:contain;background:#fff;border-radius:8px" />` : ''}
        </div>
        <div style="display:flex;gap:8px;justify-content:flex-end">
          <button type="button" id="confirmBuyCancel" class="btn-outline">Cancel</button>
          <button type="button" id="confirmBuyOk" class="btn-gold">Yes, buy this</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#confirmBuyOk').addEventListener('click', () => { overlay.remove(); resolve(true); });
    overlay.querySelector('#confirmBuyCancel').addEventListener('click', () => { overlay.remove(); resolve(false); });
  });
}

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
  const saveBtn = document.getElementById('saveDesign');
  const saveStatus = document.getElementById('saveStatus');
  const designNameInput = document.getElementById('designName');
  const designStage = document.getElementById('designStage');
  const stickerLayerEl = document.getElementById('stickerLayer');
  const emptyEl = document.getElementById('designEmpty');
  const designTarget = document.getElementById('designTarget');
  const layerBox = document.getElementById('layerBox');
  const layerListEl = document.getElementById('layerList');
  const layerCount = document.getElementById('layerCount');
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

  // Each side of the shirt has a 2D layout canvas that covers the whole 2D
  // picture. The canvas is the texture of one decal on that side of the 3D
  // shirt, so every change in the 2D editor shows on the shirt at once.
  let layerSeq = 0;
  function makeLayer(img, url, fileName, file) {
    return {
      id: `L${++layerSeq}`,
      img,
      url,
      fileName,
      file: file || null,
      aspect: img.naturalWidth / img.naturalHeight,
      size: 1,
      cx: 0.5,
      cy: 0.5,
      wFrac: 0,
      hFrac: 0
    };
  }
  const designs = {
    front: { layers: [], selectedId: null },
    back: { layers: [], selectedId: null }
  };
  let activeSide = 'front';
  const printSides = {
    front: { canvas: document.createElement('canvas'), texture: null, material: null },
    back: { canvas: document.createElement('canvas'), texture: null, material: null }
  };
  for (const s of SIDES) {
    printSides[s].canvas.width = LAYOUT_W;
    printSides[s].canvas.height = Math.round(LAYOUT_W / STAGE_ASPECT);
  }

  let holder = null;
  let modelBounds = null;
  let decalTargets = [];
  const decalBuilt = { front: false, back: false };
  let baseDistance = 5;

  function activeDesign() {
    return designs[activeSide];
  }

  function layerById(sideKey, id) {
    return designs[sideKey].layers.find(l => l.id === id) || null;
  }

  function selectedLayer() {
    const d = activeDesign();
    return d.layers.find(l => l.id === d.selectedId) || null;
  }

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

  /* ----- Print-area decals on the 3D shirt (one per side, built on first use) ----- */

  function setupPrintSides() {
    const hPx = Math.round(LAYOUT_W / STAGE_ASPECT);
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

  function ensureDecal(sideKey) {
    if (decalBuilt[sideKey] || !modelBounds) return;
    scene.updateMatrixWorld(true);

    const size = modelBounds.getSize(new THREE.Vector3());
    const depth = Math.max(size.z * 0.55, 0.05);
    const isBack = sideKey === 'back';
    const position = new THREE.Vector3(0, 0, isBack ? modelBounds.min.z - 0.001 : modelBounds.max.z + 0.001);
    const orientation = new THREE.Euler(0, isBack ? Math.PI : 0, 0);
    const box = new THREE.Vector3(STAGE_VIEW_W, STAGE_VIEW_H, depth);
    const side = printSides[sideKey];

    for (const mesh of decalTargets) {
      const geo = new DecalGeometry(mesh, position, orientation, box);
      if (!geo.attributes.position || geo.attributes.position.count === 0) {
        geo.dispose();
        continue;
      }
      // DecalGeometry outputs vertices in world space, so the decal goes on the scene.
      const decal = new THREE.Mesh(geo, side.material);
      decal.renderOrder = 2;
      decal.frustumCulled = false;
      scene.add(decal);
    }
    decalBuilt[sideKey] = true;
    redrawLayout(sideKey);
  }

  /* ----- 2D editor: layers on the T-shirt picture ----- */

  // Layer size as a fraction of the stage. cx, cy: layer center on the stage.
  function applyLayerSize(layer) {
    let w = STICKER_BASE * layer.size;
    let h = w * STAGE_ASPECT / (layer.aspect || 1);
    const m = Math.max(w, h);
    if (m > 1) {
      w /= m;
      h /= m;
    }
    layer.wFrac = w;
    layer.hFrac = h;
    layer.cx = clamp(layer.cx, w / 2, 1 - w / 2);
    layer.cy = clamp(layer.cy, h / 2, 1 - h / 2);
  }

  function placeStickerEl(el, layer) {
    el.style.width = `${layer.wFrac * 100}%`;
    el.style.left = `${layer.cx * 100}%`;
    el.style.top = `${layer.cy * 100}%`;
  }

  function redrawLayout(sideKey) {
    const ps = printSides[sideKey];
    const layers = designs[sideKey].layers;
    const ctx = ps.canvas.getContext('2d');
    ctx.clearRect(0, 0, ps.canvas.width, ps.canvas.height);
    if (layers.length) {
      const W = ps.canvas.width;
      const H = ps.canvas.height;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      for (const l of layers) {
        ctx.drawImage(
          l.img,
          (l.cx - l.wFrac / 2) * W,
          (l.cy - l.hFrac / 2) * H,
          l.wFrac * W,
          l.hFrac * H
        );
      }
    }
    if (ps.texture) ps.texture.needsUpdate = true;
  }

  // One sticker element per layer of the active side, in layer order.
  function buildStickers() {
    stickerLayerEl.innerHTML = '';
    const d = activeDesign();
    d.layers.forEach((layer, index) => {
      const el = document.createElement('div');
      el.className = 'design-sticker' + (layer.id === d.selectedId ? ' selected' : '');
      el.dataset.id = layer.id;
      el.style.zIndex = String(index + 1);
      const img = document.createElement('img');
      img.src = layer.url;
      img.alt = layer.fileName;
      img.draggable = false;
      el.appendChild(img);
      placeStickerEl(el, layer);
      el.addEventListener('pointerdown', (e) => onStickerDown(e, layer.id, el));
      el.addEventListener('pointermove', onStickerMove);
      el.addEventListener('pointerup', onStickerUp);
      el.addEventListener('pointercancel', onStickerUp);
      el.addEventListener('lostpointercapture', onStickerUp);
      stickerLayerEl.appendChild(el);
    });
  }

  function layerRowHtml(layer, index, total, selected) {
    const canUp = index < total - 1;
    const canDown = index > 0;
    return `<div class="layer-row${selected ? ' selected' : ''}" data-id="${layer.id}">
      <img class="layer-thumb" src="${esc(layer.url)}" alt="" />
      <span class="layer-name">${esc(layer.fileName)}</span>
      <button type="button" class="layer-btn" data-act="up" title="Bring forward" aria-label="Bring forward"${canUp ? '' : ' disabled'}>↑</button>
      <button type="button" class="layer-btn" data-act="down" title="Send backward" aria-label="Send backward"${canDown ? '' : ' disabled'}>↓</button>
      <button type="button" class="layer-btn layer-del" data-act="del" title="Remove this image" aria-label="Remove this image">×</button>
    </div>`;
  }

  // Update the tabs, the picture, the layer list and the size slider.
  function syncUI() {
    for (const tab of tabs) {
      const sideKey = tab.dataset.side;
      const on = sideKey === activeSide;
      tab.classList.toggle('active', on);
      tab.setAttribute('aria-selected', on ? 'true' : 'false');
      tab.classList.toggle('has-design', designs[sideKey].layers.length > 0);
    }
    designStage.classList.toggle('side-back', activeSide === 'back');
    designTarget.textContent = activeSide === 'back' ? 'Back' : 'Front';

    const d = activeDesign();
    const hasLayers = d.layers.length > 0;
    const layer = selectedLayer();
    emptyEl.classList.toggle('hidden', hasLayers);
    controlsBox.classList.toggle('hidden', !hasLayers || !layer);
    layerBox.classList.toggle('hidden', !hasLayers);

    if (hasLayers) {
      layerCount.textContent = String(d.layers.length);
      let rows = '';
      // Top layer first in the list.
      for (let i = d.layers.length - 1; i >= 0; i--) {
        rows += layerRowHtml(d.layers[i], i, d.layers.length, d.layers[i].id === d.selectedId);
      }
      layerListEl.innerHTML = rows;
    } else {
      layerCount.textContent = '0';
      layerListEl.innerHTML = '';
    }

    if (layer) {
      const pct = Math.round(layer.size * 100);
      sizeInput.value = String(pct);
      sizeVal.textContent = `${pct}%`;
    } else {
      sizeInput.value = '100';
      sizeVal.textContent = '100%';
    }
  }

  function refreshActiveSide() {
    redrawLayout(activeSide);
    buildStickers();
    syncUI();
  }

  function selectLayer(id) {
    const d = activeDesign();
    if (d.selectedId === id) return;
    d.selectedId = id;
    for (const el of Array.from(stickerLayerEl.children)) {
      el.classList.toggle('selected', el.dataset.id === id);
    }
    syncUI();
  }

  function removeLayer(sideKey, id) {
    const d = designs[sideKey];
    const idx = d.layers.findIndex(l => l.id === id);
    if (idx < 0) return;
    const [removed] = d.layers.splice(idx, 1);
    if (removed.url) URL.revokeObjectURL(removed.url);
    if (d.selectedId === id) {
      const next = d.layers[Math.min(idx, d.layers.length - 1)] || null;
      d.selectedId = next ? next.id : null;
    }
    fileInput.value = '';
    errorEl.classList.add('hidden');
    redrawLayout(sideKey);
    if (sideKey === activeSide) {
      buildStickers();
    }
    syncUI();
  }

  function moveLayer(sideKey, id, dir) {
    const d = designs[sideKey];
    const idx = d.layers.findIndex(l => l.id === id);
    const j = idx + dir;
    if (idx < 0 || j < 0 || j >= d.layers.length) return;
    [d.layers[idx], d.layers[j]] = [d.layers[j], d.layers[idx]];
    redrawLayout(sideKey);
    if (sideKey === activeSide) buildStickers();
    syncUI();
  }

  layerListEl.addEventListener('click', (e) => {
    const row = e.target.closest('.layer-row');
    if (!row) return;
    const id = row.dataset.id;
    const btn = e.target.closest('button.layer-btn');
    if (!btn) {
      selectLayer(id);
      return;
    }
    const act = btn.dataset.act;
    if (act === 'up') moveLayer(activeSide, id, 1);
    else if (act === 'down') moveLayer(activeSide, id, -1);
    else if (act === 'del') removeLayer(activeSide, id);
  });

  function switchSide(sideKey) {
    if (sideKey === activeSide) return;
    activeSide = sideKey;
    const d = activeDesign();
    if (d.layers.length && !d.layers.some(l => l.id === d.selectedId)) {
      d.selectedId = d.layers[d.layers.length - 1].id;
    }
    if (d.layers.length) ensureDecal(sideKey);
    buildStickers();
    syncUI();
    faceSide(sideKey);
    controls.autoRotate = false;
    spinToggle.textContent = 'Start Rotation';
  }

  for (const tab of tabs) {
    tab.addEventListener('click', () => switchSide(tab.dataset.side));
  }

  // Drag a sticker anywhere on the T-shirt picture.
  let drag = null;

  function onStickerDown(e, layerId, el) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const sideKey = activeSide;
    const layer = layerById(sideKey, layerId);
    if (!layer) return;
    e.preventDefault();
    selectLayer(layerId);
    const rect = designStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    drag = {
      pointerId: e.pointerId,
      sideKey,
      layerId,
      el,
      rect,
      // Pointer offset from the sticker center, in stage fractions.
      dx: (e.clientX - rect.left) / rect.width - layer.cx,
      dy: (e.clientY - rect.top) / rect.height - layer.cy
    };
    try { el.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    el.classList.add('dragging');
  }

  function onStickerMove(e) {
    if (!drag || e.pointerId !== drag.pointerId) return;
    const layer = layerById(drag.sideKey, drag.layerId);
    if (!layer) return;
    const r = drag.rect;
    layer.cx = (e.clientX - r.left) / r.width - drag.dx;
    layer.cy = (e.clientY - r.top) / r.height - drag.dy;
    applyLayerSize(layer);
    placeStickerEl(drag.el, layer);
    redrawLayout(drag.sideKey);
  }

  function onStickerUp(e) {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    if (drag.el) drag.el.classList.remove('dragging');
    drag = null;
  }

  /* ----- Upload / size / remove (for the active side) ----- */

  function showError(text) {
    errorEl.textContent = text;
    errorEl.classList.remove('hidden');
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

    // The image becomes a new layer on the side that is open in the editor now.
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
      const layer = makeLayer(img, url, file.name, file);
      applyLayerSize(layer);
      d.layers.push(layer);
      d.selectedId = layer.id;
      fileInput.value = '';
      ensureDecal(sideKey);
      redrawLayout(sideKey);
      if (sideKey === activeSide) buildStickers();
      syncUI();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showError('This image cannot be read. Try another file.');
    };
    img.src = url;
  });

  sizeInput.addEventListener('input', () => {
    const layer = selectedLayer();
    if (!layer) return;
    layer.size = Number(sizeInput.value) / 100;
    sizeVal.textContent = `${sizeInput.value}%`;
    applyLayerSize(layer);
    const el = stickerLayerEl.querySelector(`.design-sticker[data-id="${layer.id}"]`);
    if (el) placeStickerEl(el, layer);
    redrawLayout(activeSide);
  });

  removeBtn.addEventListener('click', () => {
    const d = activeDesign();
    if (d.selectedId) removeLayer(activeSide, d.selectedId);
  });

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = reject;
      r.readAsDataURL(file);
    });
  }

  saveBtn.addEventListener('click', async () => {
    const hasAny = designs.front.layers.length || designs.back.layers.length;
    if (!hasAny) {
      saveStatus.textContent = 'Add at least one image before saving.';
      return;
    }
    saveBtn.disabled = true;
    saveStatus.textContent = 'Saving...';
    try {
      // Upload raw images once each.
      const rawMap = new Map();
      for (const side of SIDES) {
        for (const l of designs[side].layers) {
          if (l.file && !rawMap.has(l.file)) rawMap.set(l.file, null);
        }
      }
      for (const [file] of rawMap) {
        const dataUrl = await readFileAsDataUrl(file);
        const res = await api.uploadImage(dataUrl);
        rawMap.set(file, res.url);
      }

      let frontUrl = '';
      let backUrl = '';
      if (designs.front.layers.length) {
        frontUrl = (await api.uploadImage(printSides.front.canvas.toDataURL('image/png'))).url;
      }
      if (designs.back.layers.length) {
        backUrl = (await api.uploadImage(printSides.back.canvas.toDataURL('image/png'))).url;
      }

      const metadata = {
        model_url: MODEL_URL,
        stage_aspect: STAGE_ASPECT,
        stage_view_w: STAGE_VIEW_W,
        layout_w: LAYOUT_W,
        sides: {}
      };
      for (const side of SIDES) {
        metadata.sides[side] = designs[side].layers.map(l => ({
          file_name: l.fileName,
          cx: l.cx,
          cy: l.cy,
          size: l.size,
          aspect: l.aspect,
          wFrac: l.wFrac,
          hFrac: l.hFrac,
          raw_image_url: l.file ? (rawMap.get(l.file) || '') : (l.url || '')
        }));
      }
      const rawImages = [...new Set([...rawMap.values()].filter(Boolean))];

      await api.saveCustomDesign({
        name: (designNameInput.value || '').trim(),
        customer_email: '',
        image_front_url: frontUrl,
        image_back_url: backUrl,
        metadata,
        raw_images: rawImages,
        notes: ''
      });
      saveStatus.textContent = 'Saved to Back Office.';
    } catch (e) {
      saveStatus.textContent = `Save failed: ${e && e.message ? e.message : e}`;
    } finally {
      saveBtn.disabled = false;
    }
  });

  const saveImageBtn = document.getElementById('saveImage');
  const buyDesignBtn = document.getElementById('buyDesign');
  const presetBtns = Array.from(document.querySelectorAll('[data-sticker-preset]'));

  if (saveImageBtn) {
    saveImageBtn.addEventListener('click', () => {
      const hasFront = designs.front.layers.length > 0;
      const hasBack = designs.back.layers.length > 0;
      if (!hasFront && !hasBack) {
        saveStatus.textContent = 'Add an image before saving.';
        return;
      }
      let n = 0;
      if (hasFront) { downloadCanvas(printSides.front.canvas, 'custom-front.png'); n++; }
      if (hasBack) { downloadCanvas(printSides.back.canvas, 'custom-back.png'); n++; }
      saveStatus.textContent = `Saved ${n} image(s) to your device.`;
    });
  }

  function downloadCanvas(canvas, filename) {
    try {
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e) {
      saveStatus.textContent = 'Could not save image.';
    }
  }

  const STICKER_PRESETS = {
    small: { size: 0.35, cx: 0.5, cy: 0.32 },
    medium: { size: 0.6, cx: 0.5, cy: 0.45 },
    large: { size: 0.9, cx: 0.5, cy: 0.5 }
  };
  presetBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      const preset = STICKER_PRESETS[btn.dataset.stickerPreset];
      if (!preset) return;
      const layer = selectedLayer() || (activeDesign().layers.length ? activeDesign().layers[activeDesign().layers.length - 1] : null);
      if (!layer) {
        saveStatus.textContent = 'Add an image first.';
        return;
      }
      layer.size = preset.size;
      layer.cx = preset.cx;
      layer.cy = preset.cy;
      applyLayerSize(layer);
      const el = stickerLayerEl.querySelector(`.design-sticker[data-id="${layer.id}"]`);
      if (el) placeStickerEl(el, layer);
      redrawLayout(activeSide);
      syncUI();
      saveStatus.textContent = `Applied ${btn.dataset.stickerPreset} sticker size.`;
    });
  });

  if (buyDesignBtn) {
    buyDesignBtn.addEventListener('click', async () => {
      const hasAny = designs.front.layers.length || designs.back.layers.length;
      if (!hasAny) {
        saveStatus.textContent = 'Add at least one image before buying.';
        return;
      }
      const tshirtSize = (window.prompt('T-shirt size (S, M, L, XL, XXL):', 'M') || 'M').trim().toUpperCase();
      const printChoice = (window.prompt('Print size: small, medium, large', 'medium') || 'medium').trim().toLowerCase();
      const rates = { small: 299, medium: 499, large: 799 };
      const rate = rates[printChoice] || 499;
      const frontData = designs.front.layers.length ? printSides.front.canvas.toDataURL('image/png') : '';
      const backData = designs.back.layers.length ? printSides.back.canvas.toDataURL('image/png') : '';

      const ok = await confirmDesign(frontData, backData);
      if (!ok) {
        saveStatus.textContent = 'Purchase cancelled.';
        return;
      }

      buyDesignBtn.disabled = true;
      saveStatus.textContent = 'Preparing your T-shirt...';
      try {
        // Upload composed images.
        let frontUrl = '';
        let backUrl = '';
        if (frontData) {
          frontUrl = (await api.uploadImage(frontData)).url;
        }
        if (backData) {
          backUrl = (await api.uploadImage(backData)).url;
        }
        const image = frontUrl || backUrl || '/uploads/q7-logo.png';
        const name = `${(designNameInput.value || '').trim() || 'Custom T-Shirt'} (${printChoice})`;
        const product = {
          id: 0,
          sku: 'CUSTOM',
          name,
          price: rate,
          image_url: image,
          stock_qty: 99,
          sizes: [tshirtSize],
          colors: [{ name: 'Custom Design' }]
        };
        const { addToCart } = await import('./store.js');
        addToCart(product, tshirtSize, 'Custom Design', 1);
        saveStatus.textContent = 'Added to your bag. Redirecting to store...';
        setTimeout(() => { window.location.href = './index.html'; }, 800);
      } catch (e) {
        saveStatus.textContent = `Buy failed: ${e && e.message ? e.message : e}`;
      } finally {
        buyDesignBtn.disabled = false;
      }
    });
  }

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

  resize();
  resetCamera();
  animate();
  setOverlay('');

  // If the user added images while the model was loading, show them now.
  for (const sideKey of SIDES) {
    for (const layer of designs[sideKey].layers) applyLayerSize(layer);
    if (designs[sideKey].layers.length) ensureDecal(sideKey);
  }
  if (designs[activeSide].layers.length) buildStickers();
  syncUI();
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
