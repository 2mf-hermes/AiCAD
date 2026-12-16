import { useEffect, useLayoutEffect, useRef } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { uploadMeshBuffers } from './meshBufferUpload';
import type { BodyMesh, GeometryResult } from '../core/geometry/kernel';
import type { TopologyDescriptor } from '../core/geometry/topology';
import type { AppearanceSettings } from '../core/geometry/materials';
import type { MeshPreviewBounds } from '../core/geometry/meshPreviewGeometry';

export type SelectionMode = 'body' | 'face' | 'edge';
type ViewBody = Pick<BodyMesh, 'id' | 'edgeGroups' | 'topology'> & { wireIndices?: Uint32Array; edges: number[] | Float32Array; mesh: Pick<BodyMesh['mesh'], 'faceGroups'> & { vertices: number[] | Float32Array; triangles: number[] | Uint32Array; normals?: number[] | Float32Array }; previewBounds?: { surface: MeshPreviewBounds; wire: MeshPreviewBounds } };
const emptyTopologySelection: string[] = [];

function applyPreviewBounds(geometry: THREE.BufferGeometry, bounds: MeshPreviewBounds | undefined) {
  if (!bounds) return;
  geometry.boundingBox = new THREE.Box3(new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(...bounds.center), bounds.radius);
}

export function findFaceDescriptor(body: ViewBody, faceIndex: number | undefined | null): TopologyDescriptor | null {
  if (faceIndex == null || faceIndex < 0) return null;
  const triIndex = faceIndex * 3;
  const group = body.mesh.faceGroups.find(item => triIndex >= item.start && triIndex < item.start + item.count);
  if (!group) return null;
  return body.topology.faces.find(face => face.meshId === group.faceId) ?? null;
}

export function findEdgeDescriptor(body: ViewBody, vertexIndex: number | undefined | null): TopologyDescriptor | null {
  if (vertexIndex == null || vertexIndex < 0) return null;
  const group = body.edgeGroups.find(item => vertexIndex >= item.start && vertexIndex < item.start + item.count);
  if (!group) return null;
  return body.topology.edges.find(edge => edge.meshId === group.edgeId) ?? null;
}

export function GeometryViewport({
  result,
  selected,
  selectedTopology = emptyTopologySelection,
  selectionMode = 'body',
  onSelect,
  onSelectTopology,
  upAxis,
  appearance,
  showCenterOfMass = false,
  view = 'iso',
  placements,
  meshHighlight,
  onTriangle,
  label = '3D 模型視窗',
  preparing = false,
}: {
  result: (Pick<GeometryResult, 'centerOfMass' | 'cosmeticThreads'> & { bodies: ViewBody[] }) | null;
  selected: string[];
  selectedTopology?: string[];
  selectionMode?: SelectionMode;
  onSelect: (id: string, additive: boolean) => void;
  onSelectTopology?: (descriptor: TopologyDescriptor | null, additive: boolean) => void;
  upAxis: 'Y' | 'Z';
  appearance?: AppearanceSettings;
  showCenterOfMass?: boolean;
  view?: string;
  placements?: readonly { id: string; body: ViewBody; matrix: THREE.Matrix4 }[];
  meshHighlight?: readonly (readonly [number, number, number])[];
  onTriangle?: (index: number) => void;
  label?: string;
  preparing?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const retiredResources = useRef<{ dispose: () => void }[]>([]);
  const pendingCompilations = useRef(new Set<Promise<unknown>>());
  const sceneGeneration = useRef(0);
  const select = useRef(onSelect); select.current = onSelect;
  const selectTriangle = useRef(onTriangle); selectTriangle.current = onTriangle;
  const selectTopology = useRef(onSelectTopology); selectTopology.current = onSelectTopology;
  const modeRef = useRef<SelectionMode>(selectionMode); modeRef.current = selectionMode;
  const selectionRef = useRef({ selected, selectedTopology }); selectionRef.current = { selected, selectedTopology };
  const updateSelectionRef = useRef<(() => void) | null>(null);
  useEffect(() => { updateSelectionRef.current?.(); }, [selected, selectedTopology]);
  const cameraMemo = useRef<{ upAxis: 'Y' | 'Z'; view: string; position: THREE.Vector3; target: THREE.Vector3 } | null>(null);

  useLayoutEffect(() => {
    sceneGeneration.current++;
    if (host.current) host.current.dataset.renderReady = 'false';
  }, [result, selectedTopology, upAxis, appearance, showCenterOfMass, view, placements, meshHighlight, preparing]);

  useEffect(() => {
    const node = host.current; if (!node) return;
    const generation = sceneGeneration.current;
    node.dataset.renderReady = 'false';
    if (preparing) return;
    const scene = new THREE.Scene();
    const renderer = rendererRef.current ?? new THREE.WebGLRenderer({ antialias: true, alpha: true });
    rendererRef.current = renderer;
    renderer.debug.checkShaderErrors = import.meta.env.DEV;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    if (renderer.domElement.parentElement !== node) node.appendChild(renderer.domElement);
    const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1000000);
    camera.up.set(0, upAxis === 'Y' ? 1 : 0, upAxis === 'Z' ? 1 : 0);
    const controls = new OrbitControls(camera, renderer.domElement); controls.enableDamping = true;
    scene.add(new THREE.HemisphereLight(0xffffff, 0x44505f, 2.3));
    const light = new THREE.DirectionalLight(0xffffff, 3); light.position.set(100, -100, 200); scene.add(light);
    const geometryGroup = new THREE.Group(); scene.add(geometryGroup);
    const disposables: { dispose: () => void }[] = [];
    const meshes: THREE.Mesh[] = [];
    const edgeObjects: THREE.LineSegments[] = [];
    const selectedTopoSet = new Set(selectedTopology);

    const textureRoughnessDelta = appearance?.textureStyle === 'matte' ? 0.25
      : appearance?.textureStyle === 'brushed' ? 0.08
      : appearance?.textureStyle === 'anodized' ? 0.04
      : appearance?.textureStyle === 'glossy' ? -0.25
      : 0;
    const opacity = appearance?.opacity ?? 1;
    const baseMaterial = new THREE.MeshStandardMaterial({
      color: appearance?.color ? new THREE.Color(appearance.color) : 0xa7bac6,
      metalness: Math.min(1, Math.max(0, appearance?.metalness ?? 0.2)),
      roughness: Math.min(1, Math.max(0.05, (appearance?.roughness ?? 0.42) + textureRoughnessDelta)),
      opacity,
      transparent: opacity < 0.99,
      side: opacity < 0.99 ? THREE.DoubleSide : THREE.FrontSide,
    });
    const bodySelectedMaterial = new THREE.MeshStandardMaterial({ color: 0x4c8dff, metalness: 0.2, roughness: 0.42 });
    const faceSelectedMaterial = new THREE.MeshStandardMaterial({ color: 0xf59e0b, metalness: 0.15, roughness: 0.35 });
    const edgeDefaultMaterial = new THREE.LineBasicMaterial({ color: 0x334652 });
    const edgeHighlightMaterial = new THREE.LineBasicMaterial({ color: 0xf97316, depthTest: false });
    disposables.push(baseMaterial, bodySelectedMaterial, faceSelectedMaterial, edgeDefaultMaterial, edgeHighlightMaterial);

    for (const { body, id, matrix } of placements ?? (result?.bodies ?? []).map(body => ({ body, id: body.id, matrix: undefined }))) {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', body.mesh.vertices instanceof Float32Array ? new THREE.BufferAttribute(body.mesh.vertices, 3) : new THREE.Float32BufferAttribute(body.mesh.vertices, 3));
      geometry.setIndex(body.mesh.triangles instanceof Uint32Array ? new THREE.BufferAttribute(body.mesh.triangles, 1) : body.mesh.triangles);
      if (body.mesh.normals) geometry.setAttribute('normal', new THREE.BufferAttribute(body.mesh.normals instanceof Float32Array ? body.mesh.normals : new Float32Array(body.mesh.normals), 3));
      else geometry.computeVertexNormals();
      applyPreviewBounds(geometry, body.previewBounds?.surface);
      const isBodySelected = selectionRef.current.selected.includes(id);
      const faceByMeshId = new Map(body.topology.faces.map(face => [face.meshId, face]));
      if (body.mesh.faceGroups.length) {
        for (const group of body.mesh.faceGroups) {
          const desc = faceByMeshId.get(group.faceId);
          const materialIndex = desc && selectedTopoSet.has(desc.id) ? 2 : isBodySelected ? 1 : 0;
          geometry.addGroup(group.start, group.count, materialIndex);
        }
      } else {
        geometry.addGroup(0, body.mesh.triangles.length, isBodySelected ? 1 : 0);
      }
      const mesh = new THREE.Mesh(geometry, [baseMaterial, bodySelectedMaterial, faceSelectedMaterial]);
      mesh.userData = { id, body };
      if (matrix) mesh.applyMatrix4(matrix);
      meshes.push(mesh);
      geometryGroup.add(mesh);
      disposables.push(geometry);

      const edgeGeometry = new THREE.BufferGeometry();
      if (body.wireIndices) {
        edgeGeometry.setAttribute('position', geometry.getAttribute('position'));
        edgeGeometry.setIndex(new THREE.BufferAttribute(body.wireIndices, 1));
      } else {
        edgeGeometry.setAttribute('position', new THREE.BufferAttribute(body.edges instanceof Float32Array ? body.edges : new Float32Array(body.edges), 3));
      }
      applyPreviewBounds(edgeGeometry, body.previewBounds?.wire);
      const edgesLine = new THREE.LineSegments(edgeGeometry, edgeDefaultMaterial);
      edgesLine.userData = { id, body };
      if (matrix) edgesLine.applyMatrix4(matrix);
      edgeObjects.push(edgesLine);
      geometryGroup.add(edgesLine);
      disposables.push(edgeGeometry);

      const edgeByMeshId = new Map(body.topology.edges.map(edge => [edge.meshId, edge]));
      const highlightCoords: number[] = [];
      for (const group of body.edgeGroups) {
        const desc = edgeByMeshId.get(group.edgeId);
        if (!desc || !selectedTopoSet.has(desc.id)) continue;
        const start = group.start * 3;
        const end = (group.start + group.count) * 3;
        for (let i = start; i < end && i < body.edges.length; i++) highlightCoords.push(body.edges[i]);
      }
      if (highlightCoords.length) {
        const hiGeom = new THREE.BufferGeometry();
        hiGeom.setAttribute('position', new THREE.Float32BufferAttribute(highlightCoords, 3));
        const hiLine = new THREE.LineSegments(hiGeom, edgeHighlightMaterial);
        hiLine.renderOrder = 2;
        geometryGroup.add(hiLine);
        disposables.push(hiGeom);
      }
    }

    const updateSelection = () => {
      const bodies = new Set(selectionRef.current.selected);
      const topology = new Set(selectionRef.current.selectedTopology);
      for (const mesh of meshes) {
        const body = mesh.userData.body as ViewBody;
        const faceByMeshId = new Map(body.topology.faces.map(face => [face.meshId, face]));
        mesh.geometry.groups.forEach((group, index) => {
          const faceGroup = body.mesh.faceGroups[index];
          const face = faceGroup ? faceByMeshId.get(faceGroup.faceId) : undefined;
          group.materialIndex = face && topology.has(face.id) ? 2 : bodies.has(mesh.userData.id) ? 1 : 0;
        });
      }
    };
    updateSelectionRef.current = updateSelection;
    updateSelection();

    if (meshHighlight?.length) {
      const geometry = new THREE.BufferGeometry().setFromPoints(meshHighlight.map(point => new THREE.Vector3(...point)));
      const material = new THREE.PointsMaterial({ color: 0xf97316, size: 9, sizeAttenuation: false, depthTest: false });
      const overlay = meshHighlight.length === 1 ? new THREE.Points(geometry, material) : new THREE.LineLoop(geometry, edgeHighlightMaterial);
      overlay.renderOrder = 20;
      scene.add(overlay);
      disposables.push(geometry, material);
    }
    const bounds = new THREE.Box3().setFromObject(geometryGroup);
    const center = bounds.isEmpty() ? new THREE.Vector3() : bounds.getCenter(new THREE.Vector3());
    const radius = bounds.isEmpty() ? 50 : Math.max(bounds.getSize(new THREE.Vector3()).length(), 1);
    const grid = new THREE.GridHelper(radius * 3, 30, 0x485665, 0x2c3541); if (upAxis === 'Z') grid.rotation.x = Math.PI / 2;
    scene.add(grid); disposables.push(grid.geometry, ...(Array.isArray(grid.material) ? grid.material : [grid.material]));

    if (showCenterOfMass && result?.centerOfMass) {
      const [cx, cy, cz] = result.centerOfMass;
      const markerRadius = Math.max(radius * 0.018, 0.8);
      const crossArm = markerRadius * 3.2;
      const cgSphereGeo = new THREE.SphereGeometry(markerRadius, 16, 16);
      const cgSphereMat = new THREE.MeshBasicMaterial({ color: 0xef4444, depthTest: false });
      const cgSphere = new THREE.Mesh(cgSphereGeo, cgSphereMat);
      cgSphere.position.set(cx, cy, cz);
      cgSphere.renderOrder = 20;
      scene.add(cgSphere);
      const crossPositions = new Float32Array([
        cx - crossArm, cy, cz, cx + crossArm, cy, cz,
        cx, cy - crossArm, cz, cx, cy + crossArm, cz,
        cx, cy, cz - crossArm, cx, cy, cz + crossArm,
      ]);
      const crossGeo = new THREE.BufferGeometry();
      crossGeo.setAttribute('position', new THREE.BufferAttribute(crossPositions, 3));
      const crossMat = new THREE.LineBasicMaterial({ color: 0xfef08a, depthTest: false });
      const cross = new THREE.LineSegments(crossGeo, crossMat);
      cross.renderOrder = 21;
      scene.add(cross);
      disposables.push(cgSphereGeo, cgSphereMat, crossGeo, crossMat);
    }

    if (result?.cosmeticThreads?.length) {
      const threadMat = new THREE.LineDashedMaterial({ color: 0x38bdf8, dashSize: 1.5, gapSize: 1.0, depthTest: false });
      disposables.push(threadMat);
      for (const th of result.cosmeticThreads) {
        const segs = 32;
        const r = Math.max(th.diameter / 2, 0.5);
        const pts: THREE.Vector3[] = [];
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          if (th.axis === 'X') pts.push(new THREE.Vector3(th.x, th.y + Math.cos(a) * r, th.z + Math.sin(a) * r));
          else if (th.axis === 'Y') pts.push(new THREE.Vector3(th.x + Math.cos(a) * r, th.y, th.z + Math.sin(a) * r));
          else pts.push(new THREE.Vector3(th.x + Math.cos(a) * r, th.y + Math.sin(a) * r, th.z));
        }
        const loopGeo = new THREE.BufferGeometry().setFromPoints(pts);
        const loop = new THREE.Line(loopGeo, threadMat);
        loop.computeLineDistances();
        loop.renderOrder = 15;
        scene.add(loop);
        disposables.push(loopGeo);
      }
    }

    if (cameraMemo.current && cameraMemo.current.upAxis === upAxis && cameraMemo.current.view === view && !bounds.isEmpty()) {
      camera.position.copy(cameraMemo.current.position);
      controls.target.copy(cameraMemo.current.target);
    } else {
      const direction = view === 'front' ? new THREE.Vector3(0, -1, 0.001) : view === 'top' ? new THREE.Vector3(0.001, 0, 1) : view === 'right' ? new THREE.Vector3(1, 0, 0.001) : new THREE.Vector3(1, -1, 0.8);
      if (upAxis === 'Y') { const y = direction.y; direction.y = direction.z; direction.z = -y; }
      camera.position.copy(center.clone().add(direction.normalize().multiplyScalar(radius * 1.65)));
      controls.target.copy(center);
    }
    controls.update();

    const resize = new ResizeObserver(() => {
      const { width, height } = node.getBoundingClientRect();
      renderer.setSize(width, height);
      camera.aspect = width / Math.max(height, 1);
      camera.updateProjectionMatrix();
    });
    resize.observe(node);

    const raycaster = new THREE.Raycaster();
    raycaster.params.Line.threshold = Math.max(radius * 0.02, 0.6);
    let down = [0, 0];
    const pointerDown = (e: PointerEvent) => { down = [e.clientX, e.clientY]; };
    const click = (e: MouseEvent) => {
      if (node.dataset.renderReady !== 'true') return;
      if (Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 5) return;
      const rect = renderer.domElement.getBoundingClientRect();
      raycaster.setFromCamera(
        new THREE.Vector2((e.clientX - rect.left) / rect.width * 2 - 1, -(e.clientY - rect.top) / rect.height * 2 + 1),
        camera,
      );
      const additive = e.ctrlKey || e.metaKey || e.shiftKey;
      const mode = modeRef.current;
      if (mode === 'edge' && selectTopology.current) {
        const edgeHit = raycaster.intersectObjects(edgeObjects)[0];
        if (edgeHit) {
          const body = edgeHit.object.userData.body as BodyMesh | undefined;
          const descriptor = body ? findEdgeDescriptor(body, edgeHit.index) : null;
          selectTopology.current(descriptor, additive);
          return;
        }
        selectTopology.current(null, additive);
        return;
      }
      if (mode === 'face' && selectTopology.current) {
        const faceHit = raycaster.intersectObjects(meshes)[0];
        if (faceHit) {
          const body = faceHit.object.userData.body as BodyMesh | undefined;
          const descriptor = body ? findFaceDescriptor(body, faceHit.faceIndex) : null;
          selectTopology.current(descriptor, additive);
          return;
        }
        selectTopology.current(null, additive);
        return;
      }
      const hit = raycaster.intersectObjects(meshes)[0];
      if (selectTriangle.current && hit?.faceIndex != null) { selectTriangle.current(hit.faceIndex); return; }
      select.current(hit?.object.userData.id ?? '', additive);
    };
    renderer.domElement.addEventListener('pointerdown', pointerDown);
    renderer.domElement.addEventListener('click', click);

    let frame = 0;
    const animate = () => {
      if (generation !== sceneGeneration.current) return;
      controls.update();
      if (!bounds.isEmpty()) {
        cameraMemo.current = { upAxis, view, position: camera.position.clone(), target: controls.target.clone() };
      }
      renderer.render(scene, camera);
      node.dataset.renderReady = 'true';
      // Keep shared shader programs alive until the replacement scene has acquired them.
      const retired = retiredResources.current;
      retiredResources.current = [];
      if (retired.length) void Promise.all([...pendingCompilations.current]).then(() => retired.forEach(item => item.dispose()));
      frame = requestAnimationFrame(animate);
    };
    const upload = new AbortController();
    const geometries = disposables.filter((item): item is THREE.BufferGeometry => item instanceof THREE.BufferGeometry);
    const needsUpload = geometries.some(geometry => [...Object.values(geometry.attributes), ...(geometry.index ? [geometry.index] : [])].some(attribute => attribute instanceof THREE.BufferAttribute && attribute.array.byteLength >= 256 * 1024));
    const prepare = async () => {
      if (needsUpload) {
        const dispose = await uploadMeshBuffers(renderer.getContext(), geometries, upload.signal);
        if (upload.signal.aborted) { dispose(); return; }
        disposables.push({ dispose });
        renderer.resetState();
      }
      if (upload.signal.aborted) return;
      if (needsUpload) {
        scene.updateMatrixWorld(true);
        camera.updateMatrixWorld(true);
        await renderer.compileAsync(scene, camera);
      }
      if (!upload.signal.aborted) animate();
    };
    const preparation = prepare().catch(() => {
      if (!upload.signal.aborted) { renderer.resetState(); animate(); }
    });
    pendingCompilations.current.add(preparation);
    void preparation.then(() => pendingCompilations.current.delete(preparation));

    return () => {
      if (updateSelectionRef.current === updateSelection) updateSelectionRef.current = null;
      upload.abort();
      cancelAnimationFrame(frame);
      resize.disconnect();
      renderer.domElement.removeEventListener('pointerdown', pointerDown);
      renderer.domElement.removeEventListener('click', click);
      controls.dispose();
      retiredResources.current.push(...disposables);
      renderer.renderLists.dispose();
    };
  }, [result, selectedTopology, upAxis, appearance, showCenterOfMass, view, placements, meshHighlight, preparing]);

  useEffect(() => () => {
    const renderer = rendererRef.current;
    rendererRef.current = null;
    const retired = retiredResources.current;
    retiredResources.current = [];
    renderer?.domElement.remove();
    void Promise.all([...pendingCompilations.current]).then(() => {
      retired.forEach(item => item.dispose());
      renderer?.dispose();
    });
  }, []);

  return <div className="geometry-viewport" ref={host} aria-label={label} data-selection-mode={selectionMode} />;
}
