import { api, getAuthToken, getCachedUser } from './api.js?v=13';
import { syncCartWithAccount, syncWishlistWithAccount } from './store.js?v=13';
import { mediaUrl } from './config.js';
import { enhanceSelects } from './dropdown.js';

const gate = document.getElementById('customGate');
const editor = document.getElementById('customEditor');

const MODEL_URL = './assets/models/tshirt/tshirt.glb';
const TEE_FRONT_URL = './assets/tee-front.webp';
const TEE_BACK_URL = './assets/tee-back.webp';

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

// Print size is set by the image size on the T-shirt. It is not chosen by the customer.
// The percent is the same as the "Image size" control: 30% = Small, 50-60% = Medium, 80% = Large.
const PRINT_RATES = { small: 299, medium: 499, large: 799 };
const PRINT_LABELS = { small: 'Small', medium: 'Medium', large: 'Large' };
const PRINT_AREAS = { small: 'chest', medium: 'armpit to armpit', large: 'full T-shirt' };
const PRINT_SMALL_BELOW = 0.45;
const PRINT_LARGE_FROM = 0.75;
function printCategoryForSize(size) {
  if (size < PRINT_SMALL_BELOW) return 'small';
  if (size < PRINT_LARGE_FROM) return 'medium';
  return 'large';
}

// Max width for uploaded images before compression (prevents huge files from freezing the UI)
const MAX_UPLOAD_WIDTH = 1600;

// Redraw throttle: only redraw canvas at most once per ~16ms (60fps) during active drag
let redrawFrameId = null;
let pendingRedrawSide = null;
let redrawHandler = null;

// Resize debounce
let resizeTimer = null;

// Animation frame control: only render when something changed
let needsRender = true;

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

/**
 * Builds a confirmation preview image showing the composite design
 * rendered ON the t-shirt template (tee-front.png / tee-back.png).
 * This lets the customer verify their logo/image placement before buying.
 */
function buildTeePreview(canvas, teeUrl, sideKey) {
  return new Promise((resolve) => {
    const teeImg = new Image();
    teeImg.crossOrigin = 'anonymous';
    teeImg.onload = () => {
      const w = teeImg.naturalWidth;
      const h = teeImg.naturalHeight;
      const preview = document.createElement('canvas');
      preview.width = w;
      preview.height = h;
      const ctx = preview.getContext('2d');
      // The 2D editor stage and the T-shirt photo have the same aspect ratio.
      // So the design canvas maps 1:1 onto the whole T-shirt image.
      ctx.drawImage(teeImg, 0, 0, w, h);
      ctx.drawImage(canvas, 0, 0, w, h);
      resolve(preview.toDataURL('image/png'));
    };
    teeImg.onerror = () => {
      // Fallback: just return the flat design canvas if tee template fails
      resolve(canvas.toDataURL('image/png'));
    };
    teeImg.src = teeUrl;
  });
}

function askBuyOptions(printCategory, rate) {
  const printLabel = PRINT_LABELS[printCategory] || 'Medium';
  const printArea = PRINT_AREAS[printCategory] || 'armpit to armpit';
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    overlay.innerHTML = `
      <div style="background:#14141a;color:#f5f5f7;padding:24px;border-radius:16px;max-width:420px;width:100%;border:1px solid rgba(255,255,255,.12);box-shadow:0 25px 60px rgba(0,0,0,.6)">
        <h3 style="margin:0 0 14px;font-size:18px">Choose your T-shirt options</h3>
        <div class="buy-size-field" style="margin-bottom:12px">
          <label style="display:block;font-size:12px;color:#a1a1aa;margin-bottom:6px">T-shirt size</label>
          <select id="buySize" class="control-select">
            <option value="S">S</option>
            <option value="M" selected>M</option>
            <option value="L">L</option>
            <option value="XL">XL</option>
            <option value="XXL">XXL</option>
          </select>
        </div>
        <div style="margin-bottom:10px;padding:10px 12px;border-radius:8px;background:#1f1f25;border:1px solid rgba(255,255,255,.12);display:flex;justify-content:space-between;align-items:center;gap:10px">
          <div>
            <div style="font-size:12px;color:#a1a1aa">Print size (from your image size)</div>
            <div style="font-size:13.5px;font-weight:700;margin-top:2px">${printLabel} (${printArea})</div>
          </div>
          <strong style="color:#f5d061;font-size:16px">₹${rate}</strong>
        </div>
        <p style="margin:0 0 14px;font-size:12px;color:#a1a1aa;line-height:1.5">To change the print size, resize the image on the T-shirt and buy again.</p>
        <div style="display:flex;gap:10px;justify-content:flex-end">
          <button type="button" id="buyOptsCancel" class="btn-outline">Cancel</button>
          <button type="button" id="buyOptsOk" class="btn-gold">Continue</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    enhanceSelects(overlay);
    overlay.querySelector('#buyOptsOk').addEventListener('click', () => {
      const size = overlay.querySelector('#buySize').value;
      overlay.remove();
      resolve({ size });
    });
    overlay.querySelector('#buyOptsCancel').addEventListener('click', () => {
      overlay.remove();
      resolve(null);
    });
  });
}

function confirmDesign(frontDataUrl, backDataUrl) {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;overflow-y:auto';
    overlay.innerHTML = `
      <div style="background:#14141a;color:#f5f5f7;padding:24px;border-radius:16px;max-width:700px;width:100%;border:1px solid rgba(255,255,255,.12);box-shadow:0 25px 60px rgba(0,0,0,.6)">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">
          <span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:#22c55e"></span>
          <h3 style="margin:0;font-size:18px">Confirm Your Design</h3>
        </div>
        <p style="margin:0 0 18px;color:#a1a1aa;font-size:13px;line-height:1.5">
          Check how your design looks on the T-shirt below. Is this what you want to buy?
        </p>

        <div style="display:flex;gap:14px;flex-direction:column;align-items:center;margin-bottom:18px">
          ${frontDataUrl || backDataUrl ? `
            <div style="display:flex;gap:12px;flex-wrap:wrap;justify-content:center">
              ${frontDataUrl ? `
                <div style="text-align:center">
                  <div style="position:relative;display:inline-block;border:1px solid rgba(255,255,255,.15);border-radius:10px;overflow:hidden;box-shadow:0 15px 35px rgba(0,0,0,.45)">
                    <img src="${frontDataUrl}" alt="Front design preview" style="width:260px;display:block" />
                  </div>
                  <p style="margin:6px 0 0;font-size:12px;color:#a1a1aa">Front view</p>
                </div>
              ` : ''}
              ${backDataUrl ? `
                <div style="text-align:center">
                  <div style="position:relative;display:inline-block;border:1px solid rgba(255,255,255,.15);border-radius:10px;overflow:hidden;box-shadow:0 15px 35px rgba(0,0,0,.45)">
                    <img src="${backDataUrl}" alt="Back design preview" style="width:260px;display:block" />
                  </div>
                  <p style="margin:6px 0 0;font-size:12px;color:#a1a1aa">Back view</p>
                </div>
              ` : ''}
            </div>
          ` : `<p style="color:#a1a1aa">No design to preview.</p>`}
        </div>

        <div style="display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap">
          <button type="button" id="confirmBuyCancel" class="btn-outline">Cancel</button>
          <button type="button" id="confirmBuyEdit" class="btn-outline">Edit Design</button>
          <button type="button" id="confirmBuyOk" class="btn-gold">Yes, buy this</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    overlay.querySelector('#confirmBuyOk').addEventListener('click', () => { overlay.remove(); resolve('buy'); });
    overlay.querySelector('#confirmBuyEdit').addEventListener('click', () => { overlay.remove(); resolve('edit'); });
    overlay.querySelector('#confirmBuyCancel').addEventListener('click', () => { overlay.remove(); resolve(false); });
  });
}

/**
 * Throttled canvas redraw: schedules a single redraw per animation frame
 * instead of redrawing on every pointer move. Drastically reduces CPU/GPU load.
 */
function scheduleRedraw(sideKey) {
  pendingRedrawSide = sideKey;
  if (redrawFrameId) return;
  redrawFrameId = requestAnimationFrame(() => {
    redrawFrameId = null;
    const side = pendingRedrawSide;
    pendingRedrawSide = null;
    if (redrawHandler) redrawHandler(side);
    needsRender = true;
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
  const printSizeChip = document.getElementById('designPrintSize');
  const printSizeRate = document.getElementById('designPrintRate');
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
  // Id of the saved account design that is open in the editor (0 = new design).
  let savedDesignId = 0;

  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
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
  // Allow normal page scrolling over the 3D stage; only zoom when holding Ctrl.
  try { renderer.domElement.style.touchAction = 'pan-y'; } catch { /* ignore */ }
  try { stage.addEventListener('wheel', (e) => { if (!e.ctrlKey) e.stopImmediatePropagation(); }, { capture: true, passive: false }); } catch { /* ignore */ }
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
      dataUrl: '',
      fileName,
      file: file || null,
      // Server URL of the uploaded image file, so it is uploaded only once.
      rawUrl: '',
      aspect: img.naturalWidth / img.naturalHeight,
      size: 0.6,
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

  // Wire the module-level redraw scheduler to this viewer's redrawLayout.
  redrawHandler = (sideKey) => redrawLayout(sideKey);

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
      // Four corner dots to resize the image (like Word / PowerPoint).
      for (const dir of ['nw', 'ne', 'sw', 'se']) {
        const handle = document.createElement('span');
        handle.className = `sticker-handle ${dir}`;
        handle.dataset.handle = dir;
        handle.setAttribute('aria-hidden', 'true');
        el.appendChild(handle);
        handle.addEventListener('pointerdown', (e) => onResizeDown(e, layer.id, handle, dir));
        handle.addEventListener('pointermove', onResizeMove);
        handle.addEventListener('pointerup', onResizeUp);
        handle.addEventListener('pointercancel', onResizeUp);
        handle.addEventListener('lostpointercapture', onResizeUp);
      }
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

  // Print size of all images together: the largest image sets the rate.
  function designPrintCategory() {
    let best = 'small';
    for (const sideKey of SIDES) {
      for (const l of designs[sideKey].layers) {
        const cat = printCategoryForSize(l.wFrac / STICKER_BASE);
        if (cat === 'large' || (cat === 'medium' && best === 'small')) best = cat;
      }
    }
    return best;
  }

  // Update the size slider, the percent label and the print size chip.
  function updateSizeControls(layer) {
    if (!layer) return;
    const pct = Math.round(layer.size * 100);
    const min = Number(sizeInput.min) || 20;
    const max = Number(sizeInput.max) || 300;
    sizeInput.value = String(clamp(pct, min, max));
    sizeVal.textContent = `${pct}%`;
    const cat = printCategoryForSize(layer.wFrac / STICKER_BASE);
    if (printSizeChip) {
      printSizeChip.textContent = PRINT_LABELS[cat];
      printSizeChip.dataset.size = cat;
    }
    if (printSizeRate) printSizeRate.textContent = `₹${PRINT_RATES[cat]}`;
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
      updateSizeControls(layer);
    } else {
      sizeInput.value = '60';
      sizeVal.textContent = '60%';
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
    // Throttled redraw during drag — avoids redrawing 60+ times per second
    scheduleRedraw(drag.sideKey);
  }

  function onStickerUp(e) {
    if (!drag || (e && e.pointerId !== drag.pointerId)) return;
    if (drag.el) drag.el.classList.remove('dragging');
    drag = null;
  }

  // Resize the selected image with the four corner dots. The opposite corner stays fixed.
  let resizing = null;

  function onResizeDown(e, layerId, handle, dir) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const layer = layerById(activeSide, layerId);
    if (!layer) return;
    e.preventDefault();
    e.stopPropagation();
    selectLayer(layerId);
    const rect = designStage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const sx = dir.includes('e') ? 1 : -1;
    const sy = dir.includes('s') ? 1 : -1;
    resizing = {
      pointerId: e.pointerId,
      layerId,
      handle,
      rect,
      sx,
      sy,
      aspect: layer.aspect || 1,
      // The corner that does not move, in stage fractions.
      ax: layer.cx - sx * layer.wFrac / 2,
      ay: layer.cy - sy * layer.hFrac / 2
    };
    try { handle.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    handle.classList.add('active');
  }

  function onResizeMove(e) {
    if (!resizing || e.pointerId !== resizing.pointerId) return;
    const layer = layerById(activeSide, resizing.layerId);
    if (!layer) return;
    const { rect, sx, sy, aspect, ax, ay } = resizing;
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    const wFromX = sx * (px - ax);
    // Height change converted to the same width scale, so the image keeps its shape.
    const wFromY = sy * (py - ay) * aspect / STAGE_ASPECT;
    const maxW = Math.max(0.01, Math.min(0.6, aspect / STAGE_ASPECT));
    const minW = Math.min(0.04, maxW);
    const wFrac = clamp(Math.abs(wFromX) >= Math.abs(wFromY) ? wFromX : wFromY, minW, maxW);
    const hFrac = wFrac * STAGE_ASPECT / aspect;
    layer.size = wFrac / STICKER_BASE;
    layer.cx = ax + sx * wFrac / 2;
    layer.cy = ay + sy * hFrac / 2;
    applyLayerSize(layer);
    const el = stickerLayerEl.querySelector(`.design-sticker[data-id="${layer.id}"]`);
    if (el) placeStickerEl(el, layer);
    updateSizeControls(layer);
    scheduleRedraw(activeSide);
  }

  function onResizeUp(e) {
    if (!resizing || (e && e.pointerId !== resizing.pointerId)) return;
    if (resizing.handle) resizing.handle.classList.remove('active');
    resizing = null;
    syncUI();
  }

  /* ----- Upload / size / remove (for the active side) ----- */

  function showError(text) {
    errorEl.textContent = text;
    errorEl.classList.remove('hidden');
  }

  fileInput.addEventListener('change', async () => {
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
    showError('');
    errorEl.classList.add('hidden');
    saveStatus.textContent = 'Adding image...';
    const compressed = await compressImage(file);
    const img = new Image();
    img.onload = () => {
      if (!img.naturalWidth || !img.naturalHeight) {
        showError('This image cannot be read. Try another file.');
        saveStatus.textContent = '';
        return;
      }
      const d = designs[sideKey];
      const previewUrl = URL.createObjectURL(dataUrlToBlob(compressed));
      const layer = makeLayer(img, previewUrl, file.name, file);
      layer.dataUrl = compressed;
      applyLayerSize(layer);
      d.layers.push(layer);
      d.selectedId = layer.id;
      fileInput.value = '';
      ensureDecal(sideKey);
      redrawLayout(sideKey);
      if (sideKey === activeSide) buildStickers();
      syncUI();
      saveStatus.textContent = '';
    };
    img.onerror = () => {
      showError('This image cannot be read. Try another file.');
    };
    img.src = compressed;
  });

  sizeInput.addEventListener('input', () => {
    const layer = selectedLayer();
    if (!layer) return;
    layer.size = Number(sizeInput.value) / 100;
    applyLayerSize(layer);
    updateSizeControls(layer);
    const el = stickerLayerEl.querySelector(`.design-sticker[data-id="${layer.id}"]`);
    if (el) placeStickerEl(el, layer);
    scheduleRedraw(activeSide);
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

  function dataUrlToBlob(dataUrl) {
    const parts = String(dataUrl).split(',');
    const meta = parts[0] || '';
    const b64 = parts[1] || '';
    const mime = (meta.match(/data:([^;]+)/) || [])[1] || 'image/jpeg';
    try {
      const bin = atob(b64);
      const len = bin.length;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    } catch {
      return new Blob([], { type: mime });
    }
  }

  /**
   * Compresses/resizes an image to MAX_UPLOAD_WIDTH before turning it into a
   * data URL. Uses createImageBitmap when available to offload decoding.
   */
  function compressImage(file) {
    return new Promise(async (resolve) => {
      try {
        const bmp = await createImageBitmap(file);
        const iw = bmp.width;
        const ih = bmp.height;
        if (iw <= MAX_UPLOAD_WIDTH) {
          // No resize needed — just read as data URL
          readFileAsDataUrl(file).then(resolve);
          bmp.close && bmp.close();
          return;
        }
        const scale = MAX_UPLOAD_WIDTH / iw;
        const ow = MAX_UPLOAD_WIDTH;
        const oh = Math.round(ih * scale);
        const canvas = document.createElement('canvas');
        canvas.width = ow;
        canvas.height = oh;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(bmp, 0, 0, ow, oh);
        bmp.close && bmp.close();
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        // Fallback to Image-based approach
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.onload = () => {
          URL.revokeObjectURL(url);
          const { naturalWidth: iw, naturalHeight: ih } = img;
          if (iw <= MAX_UPLOAD_WIDTH) {
            readFileAsDataUrl(file).then(resolve);
            return;
          }
          const scale = MAX_UPLOAD_WIDTH / iw;
          const ow = MAX_UPLOAD_WIDTH;
          const oh = Math.round(ih * scale);
          const canvas = document.createElement('canvas');
          canvas.width = ow;
          canvas.height = oh;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, ow, oh);
          resolve(canvas.toDataURL('image/jpeg', 0.85));
        };
        img.onerror = () => {
          URL.revokeObjectURL(url);
          readFileAsDataUrl(file).then(resolve);
        };
        img.src = url;
      }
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
      // Upload each image file once. Images that are already on the server are reused.
      for (const side of SIDES) {
        for (const l of designs[side].layers) {
          if (l.rawUrl) continue;
          if (l.file) {
            const dataUrl = await readFileAsDataUrl(l.file);
            l.rawUrl = (await api.uploadImage(dataUrl)).url;
          } else if (String(l.dataUrl || '').startsWith('data:')) {
            l.rawUrl = (await api.uploadImage(l.dataUrl)).url;
          } else {
            l.rawUrl = l.url || '';
          }
        }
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
          raw_image_url: l.rawUrl || ''
        }));
      }
      const rawImages = [...new Set([
        ...SIDES.flatMap(side => designs[side].layers.map(l => l.rawUrl))
      ].filter(Boolean))];

      const payload = {
        name: (designNameInput.value || '').trim(),
        image_front_url: frontUrl,
        image_back_url: backUrl,
        metadata,
        raw_images: rawImages
      };
      if (savedDesignId) {
        await api.updateMyDesign(savedDesignId, payload);
        saveStatus.textContent = 'Design saved to your account.';
      } else {
        const res = await api.saveMyDesign(payload);
        savedDesignId = Number(res.id) || 0;
        saveStatus.textContent = 'Design saved to your account. Open My Account → My Designs to edit it again.';
      }
    } catch (e) {
      saveStatus.textContent = `Save failed: ${e && e.message ? e.message : e}`;
    } finally {
      saveBtn.disabled = false;
    }
  });

  const saveImageBtn = document.getElementById('saveImage');
  const buyDesignBtn = document.getElementById('buyDesign');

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

  if (buyDesignBtn) {
    buyDesignBtn.addEventListener('click', async () => {
      const hasAny = designs.front.layers.length || designs.back.layers.length;
      if (!hasAny) {
        saveStatus.textContent = 'Add at least one image before buying.';
        return;
      }
      const printChoice = designPrintCategory();
      const rate = PRINT_RATES[printChoice] || 499;
      const choice = await askBuyOptions(printChoice, rate);
      if (!choice) {
        saveStatus.textContent = 'Purchase cancelled.';
        return;
      }
      const tshirtSize = choice.size;
      // Build preview images showing the design ON the t-shirt template,
      // so the customer can verify placement before buying.
      const frontData = designs.front.layers.length
        ? await buildTeePreview(printSides.front.canvas, TEE_FRONT_URL, 'front')
        : '';
      const backData = designs.back.layers.length
        ? await buildTeePreview(printSides.back.canvas, TEE_BACK_URL, 'back')
        : '';

      const result = await confirmDesign(frontData, backData);
      if (result === 'edit') {
        saveStatus.textContent = 'Edit your design, then click Buy this T-shirt again.';
        designStage.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      if (!result) {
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
          cart_key: `custom__${Date.now()}_${Math.random().toString(36).slice(2, 6)}__${tshirtSize}`,
          sku: 'CUSTOM',
          name,
          price: rate,
          image_url: image,
          stock_qty: 99,
          sizes: [tshirtSize],
          colors: [{ name: 'Custom Design' }]
        };
        const { addToCart } = await import('./store.js?v=13');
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

  // Debounced resize: prevents rapid ResizeObserver calls from triggering
  // expensive camera recalculations and renderer resizes.
  function debouncedResize() {
    if (resizeTimer) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      resize();
      needsRender = true;
    }, 150);
  }

  if (window.ResizeObserver) {
    new ResizeObserver(debouncedResize).observe(stage);
  } else {
    window.addEventListener('resize', debouncedResize);
  }

  let sceneVisible = true;
  if (typeof IntersectionObserver !== 'undefined') {
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        sceneVisible = e.isIntersecting;
        if (sceneVisible) needsRender = true;
      }
    }, { threshold: 0.05 });
    io.observe(stage);
  }

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    // Only render when the scene is visible and something actually changed.
    if (!document.hidden && sceneVisible && (needsRender || controls.autoRotate)) {
      renderer.render(scene, camera);
      needsRender = false;
    }
  }

  syncUI();

  /* ----- Open a saved design from the account (custom-tshirts.html?design=ID) ----- */

  function loadImageEl(src) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      // Needed so the design canvas can still be saved to a PNG file.
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Image could not load'));
      img.src = src;
    });
  }

  const loadDesignId = Number(new URLSearchParams(window.location.search).get('design'));
  if (loadDesignId > 0) {
    saveStatus.textContent = 'Loading your saved design...';
    try {
      const { design } = await api.getMyDesign(loadDesignId);
      savedDesignId = Number(design.id) || 0;
      designNameInput.value = design.name || '';
      const metaSides = (design.metadata && design.metadata.sides) || {};
      let loadedCount = 0;
      let failedCount = 0;
      for (const sideKey of SIDES) {
        const list = Array.isArray(metaSides[sideKey]) ? metaSides[sideKey] : [];
        for (const s of list) {
          const rawPath = String(s.raw_image_url || '');
          if (!rawPath) continue;
          try {
            const img = await loadImageEl(mediaUrl(rawPath));
            const layer = makeLayer(img, mediaUrl(rawPath), s.file_name || 'Saved image', null);
            layer.rawUrl = rawPath;
            layer.size = Number(s.size) > 0 ? Number(s.size) : 0.6;
            layer.cx = Number.isFinite(Number(s.cx)) ? Number(s.cx) : 0.5;
            layer.cy = Number.isFinite(Number(s.cy)) ? Number(s.cy) : 0.5;
            designs[sideKey].layers.push(layer);
            loadedCount += 1;
          } catch { failedCount += 1; /* skip an image that no longer exists */ }
        }
        if (designs[sideKey].layers.length) {
          designs[sideKey].selectedId = designs[sideKey].layers[designs[sideKey].layers.length - 1].id;
        }
      }
      if (!designs.front.layers.length && designs.back.layers.length) activeSide = 'back';
      saveStatus.textContent = loadedCount
        ? 'Loaded your saved design. You can edit it or buy it.'
        : failedCount
          ? 'Some images of this saved design could not load. Add them again and save the design.'
          : 'This saved design has no images.';
    } catch (e) {
      savedDesignId = 0;
      saveStatus.textContent = `Could not load the saved design: ${e && e.message ? e.message : e}`;
    }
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
  // Open the editor at once for a known staff account, then check it again.
  const cached = getCachedUser();
  if (cached && hasStaffRole(cached)) {
    renderEditor(cached);
    syncCartWithAccount(cached).catch(() => {});
    syncWishlistWithAccount(cached).catch(() => {});
    try {
      const { user } = await api.me();
      if (!hasStaffRole(user)) {
        renderLocked('This page is only for admin and developer accounts.');
      } else {
        syncCartWithAccount(user).catch(() => {});
        syncWishlistWithAccount(user).catch(() => {});
      }
    } catch {
      // Keep the editor open when the server is slow. api.me() clears a bad token.
      if (!getAuthToken()) {
        renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
      }
    }
    return;
  }
  try {
    const { user } = await api.me();
    if (!hasStaffRole(user)) {
      renderLocked('This page is only for admin and developer accounts.');
      return;
    }
    syncCartWithAccount(user).catch(() => {});
    syncWishlistWithAccount(user).catch(() => {});
    await renderEditor(user);
  } catch {
    renderLocked('This page is only for admin and developer accounts. Sign in to open it.');
  }
}

init();
