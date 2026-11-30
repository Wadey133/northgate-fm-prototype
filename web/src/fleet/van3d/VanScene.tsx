// The 3D van (three.js). Loaded only when a van view opens. Glowing lines on dark slate; drag (or the arrow keys) to turn,
// and it turns slowly by itself when left alone. It draws nothing while off screen or in a hidden tab, and says so to its
// owner if the graphics are lost, which then shows the flat drawing.
import { useEffect, useRef } from "react";
import * as THREE from "three";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import type { Tone } from "./VanView";
import { vanShape, type Point, type Size } from "./shape";

const COLOUR: Record<Tone, number> = { ok: 0x2dd4bf, amber: 0xf5b544, rose: 0xf2667a };
export interface Projected { x: number; y: number; behind: boolean }
interface Props {
  size: Size;
  electric: boolean;
  tones: Record<string, Tone>;
  selected: string | null;
  marks: { panel: string; tone: Tone }[];
  light?: boolean;
  onProject: (points: Record<string, Projected>) => void;
  onLost: () => void;
}

export default function VanScene({ size, electric, tones, selected, marks, light, onProject, onLost }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const live = useRef({ tones, selected, marks, onProject, onLost });
  live.current = { tones, selected, marks, onProject, onLost };
  const repaint = useRef<() => void>(() => undefined);

  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const shape = vanShape(size, electric);
    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: light ? "low-power" : "default" });
    } catch {
      live.current.onLost();
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, light ? 1.5 : 2));
    const canvas = renderer.domElement;
    canvas.style.cssText = "display:block;width:100%;height:100%;touch-action:pan-y;cursor:grab";
    canvas.setAttribute("aria-hidden", "true");
    el.appendChild(canvas);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
    const van = new THREE.Group();
    scene.add(van);
    const trash: { dispose: () => void }[] = [];

    // A dark body the lines sit on, so the far side shows through only faintly.
    const outline = new THREE.Shape(shape.profile.map(([x, y]) => new THREE.Vector2(x, y)));
    const solid = new THREE.ExtrudeGeometry(outline, { depth: shape.half * 2 - 0.02, bevelEnabled: false });
    solid.translate(0, 0, -shape.half + 0.01);
    const skin = new THREE.MeshBasicMaterial({ color: 0x0f1d29, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.FrontSide });
    van.add(new THREE.Mesh(solid, skin));
    trash.push(solid, skin);

    // Each group: a crisp line, and a wide faint one over it for the glow.
    const drawn: { part: string | null; faint: boolean; core: LineMaterial; glow: LineMaterial | null }[] = [];
    for (const g of shape.groups) {
      const geometry = new LineSegmentsGeometry();
      geometry.setPositions(g.segments.flatMap(([a, b]) => [...a, ...b]));
      const core = new LineMaterial({ color: COLOUR.ok, linewidth: g.faint ? 0.8 : 1.4, transparent: true, opacity: g.faint ? 0.16 : 0.85, depthWrite: false });
      van.add(new LineSegments2(geometry, core));
      trash.push(geometry, core);
      let glow: LineMaterial | null = null;
      if (!g.faint && !light) {
        glow = new LineMaterial({ color: COLOUR.ok, linewidth: 6, transparent: true, opacity: 0.09, depthWrite: false, blending: THREE.AdditiveBlending });
        van.add(new LineSegments2(geometry, glow));
        trash.push(glow);
      }
      drawn.push({ part: g.part, faint: !!g.faint, core, glow });
    }

    // Damage marks: a dot in the middle of the panel (the records hold the panel, not the spot).
    const dot = new THREE.SphereGeometry(0.07, 16, 12);
    trash.push(dot);
    const markers = new Map<string, { mesh: THREE.Mesh; material: THREE.MeshBasicMaterial }>();
    for (const [panel, at] of Object.entries(shape.panels)) {
      const material = new THREE.MeshBasicMaterial({ color: COLOUR.amber });
      const mesh = new THREE.Mesh(dot, material);
      mesh.position.set(...at);
      mesh.visible = false;
      van.add(mesh);
      trash.push(material);
      markers.set(panel, { mesh, material });
    }
    // The floor the van stands on.
    const ring = new THREE.RingGeometry(shape.length * 0.5, shape.length * 0.504, 96);
    const ringMaterial = new THREE.MeshBasicMaterial({ color: COLOUR.ok, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
    const floor = new THREE.Mesh(ring, ringMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = -1;
    scene.add(floor);
    trash.push(ring, ringMaterial);

    // Nearside front towards the viewer to begin with, as in the flat drawing.
    let yaw = 2.5, pitch = 0.27, idleAt = performance.now() + 2500, dragging = false, px = 0, py = 0;
    let visible = true, frame = 0, last = performance.now(), frames = 0, counted = last, width = 1, height = 1;

    const resize = () => {
      width = Math.max(1, el.clientWidth);
      height = Math.max(1, el.clientHeight);
      renderer.setSize(width, height, false);
      for (const d of drawn) { d.core.resolution.set(width, height); d.glow?.resolution.set(width, height); }
      camera.aspect = width / height;
      // Far enough back that the van fits as it turns, whatever the shape of the box.
      const reach = shape.length * 0.58;
      const v = Math.tan((camera.fov * Math.PI) / 360);
      camera.position.set(0, 0.15, Math.max(reach / (v * camera.aspect), 1.75 / v) + 1.2);
      camera.lookAt(0, 0, 0);
      camera.updateProjectionMatrix();
    };
    const world = new THREE.Vector3(), normal = new THREE.Vector3();
    const project = ([x, y, z]: Point): Projected => {
      world.set(x, y, z);
      normal.copy(world).setY(0).applyEuler(van.rotation);
      van.localToWorld(world);
      world.project(camera);
      return { x: ((world.x + 1) / 2) * width, y: ((1 - world.y) / 2) * height, behind: normal.z < -0.25 };
    };
    const paint = () => {
      const now = live.current;
      for (const d of drawn) {
        const tone = (d.part && now.tones[d.part]) || "ok";
        const on = d.part !== null && d.part === now.selected;
        d.core.color.setHex(COLOUR[tone]);
        d.core.linewidth = d.faint ? 0.8 : on ? 2.6 : tone === "ok" ? 1.4 : 2;
        d.core.opacity = d.faint ? 0.16 : on || tone !== "ok" ? 1 : now.selected ? 0.5 : 0.85;
        if (d.glow) { d.glow.color.setHex(COLOUR[tone]); d.glow.opacity = on ? 0.26 : tone === "ok" ? 0.09 : 0.2; }
      }
      for (const [panel, m] of markers) {
        const mark = now.marks.filter((x) => x.panel === panel).sort((a, b) => (a.tone === "rose" ? -1 : b.tone === "rose" ? 1 : 0))[0];
        m.mesh.visible = !!mark;
        if (mark) m.material.color.setHex(COLOUR[mark.tone]);
      }
    };
    const draw = (t: number) => {
      frame = 0;
      const dt = Math.min(60, t - last);
      last = t;
      if (!dragging && t > idleAt && !live.current.selected) yaw += dt * 0.00016;
      van.rotation.set(0, yaw, 0);
      scene.rotation.x = pitch;
      scene.updateMatrixWorld();
      renderer.render(scene, camera);
      const out: Record<string, Projected> = {};
      for (const [k, a] of Object.entries(shape.anchors)) out[k] = project(a);
      live.current.onProject(out);
      frames++;
      if (t - counted >= 1000) { el.dataset.fps = String(Math.round((frames * 1000) / (t - counted))); frames = 0; counted = t; }
      ask();
    };
    const ask = () => { if (!frame && visible && !document.hidden) frame = requestAnimationFrame(draw); };
    const wake = () => { last = performance.now(); counted = last; frames = 0; ask(); };

    const down = (e: PointerEvent) => { dragging = true; px = e.clientX; py = e.clientY; canvas.setPointerCapture(e.pointerId); canvas.style.cursor = "grabbing"; };
    const move = (e: PointerEvent) => {
      if (!dragging) return;
      yaw += (e.clientX - px) * 0.008;
      pitch = Math.min(0.9, Math.max(-0.1, pitch + (e.clientY - py) * 0.004));
      px = e.clientX;
      py = e.clientY;
    };
    const up = () => { dragging = false; idleAt = performance.now() + 4000; canvas.style.cursor = "grab"; };
    const key = (e: KeyboardEvent) => {
      if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
      e.preventDefault();
      yaw += e.key === "ArrowLeft" ? -0.18 : 0.18;
      idleAt = performance.now() + 4000;
    };
    const lost = (e: Event) => { e.preventDefault(); live.current.onLost(); };
    canvas.addEventListener("pointerdown", down);
    canvas.addEventListener("pointermove", move);
    canvas.addEventListener("pointerup", up);
    canvas.addEventListener("pointercancel", up);
    canvas.addEventListener("webglcontextlost", lost);
    el.addEventListener("keydown", key);
    document.addEventListener("visibilitychange", wake);
    const sizes = new ResizeObserver(resize);
    sizes.observe(el);
    const seen = new IntersectionObserver(([x]) => { visible = !!x?.isIntersecting; el.dataset.drawing = String(visible); if (visible) wake(); });
    seen.observe(el);
    repaint.current = paint;
    resize();
    paint();
    ask();

    return () => {
      if (frame) cancelAnimationFrame(frame);
      visible = false;
      repaint.current = () => undefined;
      sizes.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", wake);
      el.removeEventListener("keydown", key);
      canvas.removeEventListener("webglcontextlost", lost);
      for (const t of trash) t.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    };
  }, [size, electric, light]);

  useEffect(() => { repaint.current(); }, [tones, selected, marks]);
  return <div ref={host} tabIndex={0} role="img" aria-label="3D drawing of the van. Drag, or use the left and right arrow keys, to turn it." className="absolute inset-0 rounded-card outline-none focus-visible:ring-2 focus-visible:ring-teal-400" data-testid="van-3d" />;
}
