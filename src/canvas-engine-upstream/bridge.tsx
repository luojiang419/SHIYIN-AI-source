import React, { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { InfiniteCanvas } from "./infinite-canvas";
import type { ViewportTransform } from "./types";

type CanvasNode = { id: string; x: number; y: number; w?: number; h?: number; type: string };
type Scene = { nodes: CanvasNode[]; viewport: ViewportTransform; tool: "select" | "pan"; panButton: "primary" | "middle"; epoch: number };
type NodeBridge = {
    renderNode: (node: CanvasNode) => HTMLElement;
    nodeSize: (node: CanvasNode) => { w: number; h: number };
    keepMounted: (node: CanvasNode) => boolean;
    keepMountedIds?: () => Set<string>;
    cacheDetached: (node: CanvasNode) => boolean;
    onViewportChange: (viewport: ViewportTransform) => void;
    onNodeMount: (node: CanvasNode, element: HTMLElement) => void;
    onNodeUnmount: (node: CanvasNode) => void;
    onNodeReplace: (node: CanvasNode, previous: HTMLElement, fresh: HTMLElement) => void;
    nodeRevision: (node: CanvasNode) => string;
    onNodeDispose: (node: CanvasNode, element: HTMLElement) => void;
    syncNode: (node: CanvasNode, element: HTMLElement) => void;
};

declare global {
    interface Window {
        CanvasEngineBridge?: NodeBridge;
        CanvasEngine?: {
            active: boolean;
            render: (nodes: CanvasNode[], viewport: ViewportTransform) => void;
            patchNodes: (nodes: CanvasNode[], ids: string[], viewport: ViewportTransform) => void;
            updateViewport: (viewport: ViewportTransform) => void;
            refreshVisibility: (ids?: string[]) => void;
            updateGeometry: (ids: string[]) => void;
            updateTool: (tool: "select" | "pan") => void;
            updatePanButton: (button: "primary" | "middle") => void;
            visibleIds: () => string[];
            clear: () => void;
            invalidate: (ids: string[]) => void;
            stats: () => { cached: number; mounted: number };
        };
    }
}

type NodeRecord = { node: CanvasNode; element: HTMLElement; revision: string; mounted: boolean };
const records = new Map<string, NodeRecord>();
const invalidated = new Set<string>();
const viewportPadding = 280;
const CLASSIC_SPATIAL_INDEX_ENABLED = true;
// 视口移动复用512px网格；模型/尺寸变化单独更新，不在每帧扫描所有节点。
class SpatialNodeIndex {
    source: CanvasNode[] | null = null;
    nodes = new Map<string, CanvasNode>();
    order = new Map<string, number>();
    cells = new Map<string, Set<string>>();
    keys = new Map<string, string[]>();
    large = new Set<string>();
    reset(nodes: CanvasNode[]) {
        this.source = nodes;
        this.nodes = new Map(nodes.map(node => [node.id, node]));
        this.order = new Map(nodes.map((node, index) => [node.id, index]));
        this.cells.clear(); this.keys.clear(); this.large.clear();
        this.update(nodes.map(node => node.id));
    }
    update(ids: string[]) {
        for (const id of ids) {
            for (const key of this.keys.get(id) || []) {
                const bucket = this.cells.get(key);
                bucket?.delete(id);
                if (!bucket?.size) this.cells.delete(key);
            }
            this.keys.delete(id); this.large.delete(id);
            const node = this.nodes.get(id);
            if (!node) continue;
            const size = window.CanvasEngineBridge?.nodeSize(node) || { w: node.w || 260, h: node.h || 160 };
            const x0 = Math.floor(node.x / 512), y0 = Math.floor(node.y / 512);
            const x1 = Math.floor((node.x + size.w) / 512), y1 = Math.floor((node.y + size.h) / 512);
            if ((x1 - x0 + 1) * (y1 - y0 + 1) > 256) { this.large.add(id); continue; }
            const keys: string[] = [];
            for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
                const key = `${x},${y}`;
                let bucket = this.cells.get(key);
                if (!bucket) { bucket = new Set(); this.cells.set(key, bucket); }
                bucket.add(id); keys.push(key);
            }
            this.keys.set(id, keys);
        }
    }
    query(left: number, top: number, right: number, bottom: number, pinned: Set<string>) {
        const x0 = Math.floor(left / 512), y0 = Math.floor(top / 512);
        const x1 = Math.floor(right / 512), y1 = Math.floor(bottom / 512);
        if ((x1 - x0 + 1) * (y1 - y0 + 1) > 16384) return [...this.nodes.values()];
        const ids = new Set([...this.large, ...pinned]);
        for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
            for (const id of this.cells.get(`${x},${y}`) || []) ids.add(id);
        }
        return [...ids].filter(id => this.nodes.has(id)).sort((a, b) => this.order.get(a)! - this.order.get(b)!).map(id => this.nodes.get(id)!);
    }
}
const spatialNodes = new SpatialNodeIndex();
// 仅限制离屏 DOM 缓存，活动节点不淘汰。媒体不再叠加第二套驻留控制器。
const detachedLimit = 192;
function disposeRecord(id: string) {
    const record = records.get(id);
    if (!record) return;
    window.CanvasEngineBridge?.onNodeDispose(record.node, record.element);
    record.element.remove();
    records.delete(id);
}
function pruneRecords(ids: Set<string>) {
    let detached = [...records.values()].filter(record => !record.mounted).length;
    for (const [id, record] of records) {
        if (!record.mounted && (!ids.has(id) || detached > detachedLimit)) {
            disposeRecord(id);
            detached--;
        }
    }
}
let currentVisibleIds: string[] = [];

function visibleNodesFor(scene: Scene, size: { width: number; height: number }) {
    const width = size.width || window.innerWidth;
    const height = size.height || window.innerHeight;
    const viewLeft = -scene.viewport.x / scene.viewport.k - viewportPadding;
    const viewTop = -scene.viewport.y / scene.viewport.k - viewportPadding;
    const viewRight = viewLeft + width / scene.viewport.k + viewportPadding * 2;
    const viewBottom = viewTop + height / scene.viewport.k + viewportPadding * 2;
    const bridge = window.CanvasEngineBridge;
    if (CLASSIC_SPATIAL_INDEX_ENABLED && spatialNodes.source !== scene.nodes) spatialNodes.reset(scene.nodes);
    const pinned = bridge?.keepMountedIds?.();
    const candidates = CLASSIC_SPATIAL_INDEX_ENABLED && pinned
        ? spatialNodes.query(viewLeft, viewTop, viewRight, viewBottom, pinned) : scene.nodes;
    return candidates.filter((node) => {
        if (pinned ? pinned.has(node.id) : bridge?.keepMounted(node)) return true;
        const size = bridge?.nodeSize(node) || { w: node.w || 260, h: node.h || 160 };
        return node.x + size.w > viewLeft && node.x < viewRight && node.y + size.h > viewTop && node.y < viewBottom;
    });
}

function viewportTransform(viewport: ViewportTransform) {
    return `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})`;
}

// 反向缩放变量只有文字节点的标签和手柄使用。写在 #world 上会让整个节点子树
// 随每次缩放重算样式，因此只写到已挂载的文字节点元素。
let inverseScale = "1";
function applyInverseScale(element: HTMLElement) {
    if (element.style.getPropertyValue("--canvas-inverse-scale") !== inverseScale) element.style.setProperty("--canvas-inverse-scale", inverseScale);
}
function syncInverseScale(viewport: ViewportTransform) {
    const next = String(1 / viewport.k);
    if (next === inverseScale) return;
    inverseScale = next;
    for (const record of records.values()) if (record.mounted && record.node.type === "text") applyInverseScale(record.element);
}

function applyViewportTransform(viewport: ViewportTransform) {
    const world = document.getElementById("world") as HTMLElement | null;
    if (!world) return;
    world.style.transform = viewportTransform(viewport);
    syncInverseScale(viewport);
}

const EngineNode = React.memo(function EngineNode({ node, epoch }: { node: CanvasNode; epoch: number }) {
    const host = useRef<HTMLSpanElement>(null);
    useLayoutEffect(() => {
        const bridge = window.CanvasEngineBridge;
        const root = host.current;
        if (!bridge || !root) return;
        const cached = records.get(node.id);
        const revision = bridge.nodeRevision(node);
        const reuse = cached && cached.node === node && cached.revision === revision && !invalidated.has(node.id);
        const element = reuse ? cached.element : bridge.renderNode(node);
        if (cached && !reuse) {
            bridge.onNodeReplace(node, cached.element, element);
            bridge.onNodeDispose(cached.node, cached.element);
            cached.element.remove();
        }
        invalidated.delete(node.id);
        records.delete(node.id);
        records.set(node.id, { node, element, revision: bridge.nodeRevision(node), mounted: true });
        root.appendChild(element);
        if (node.type === "text") applyInverseScale(element);
        bridge.syncNode(node, element);
        bridge.onNodeMount(node, element);
        return () => {
            const current = root.querySelector<HTMLElement>(`.node[data-id="${CSS.escape(node.id)}"]`) || element;
            bridge.onNodeUnmount(node);
            const record = records.get(node.id);
            if (record) { record.element = current; record.mounted = false; }
            current.remove();
            if (!bridge.cacheDetached(node)) disposeRecord(node.id);
        };
    }, [node, epoch]);
    return <span ref={host} className="canvas-engine-node-host" data-id={node.id} />;
});

function EngineApp({ scene }: { scene: Scene }) {
    const containerRef = useRef<HTMLDivElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 });
    useLayoutEffect(() => {
        const container = containerRef.current;
        if (!container) return;
        const observer = new ResizeObserver(([entry]) => {
            const { width, height } = entry.contentRect;
            setSize(previous => previous.width === width && previous.height === height ? previous : { width, height });
        });
        observer.observe(container);
        return () => observer.disconnect();
    }, []);
    const visibleNodes = useMemo(() => visibleNodesFor(scene, size), [scene.nodes, scene.viewport, scene.epoch, size]);
    currentVisibleIds = visibleNodes.map((node) => node.id);
    useLayoutEffect(() => { pruneRecords(new Set(scene.nodes.map(node => node.id))); });

    return <InfiniteCanvas
        containerRef={containerRef}
        viewport={scene.viewport}
        tool={scene.tool}
        panButton={scene.panButton}
        backgroundMode="blank"
        onViewportChange={(next) => window.CanvasEngineBridge?.onViewportChange(next)}
    >
        <svg id="links" className="links" />
        <div id="linkControls" className="link-controls" />
        <div id="nodes">{visibleNodes.map((node) => <EngineNode key={node.id} node={node} epoch={nodeVersions.get(node.id) || 0} />)}</div>
    </InfiniteCanvas>;
}

const mount = document.getElementById("canvasEngineRoot");
const nodeVersions = new Map<string, number>();
if (mount && !mount.hidden) {
    const root = createRoot(mount);
    let scene: Scene = { nodes: [], viewport: { x: 0, y: 0, k: 1 }, tool: "select", panButton: "middle", epoch: 0 };
    let viewportRenderFrame = 0;
    let renderedVisibleKey = "";
    const draw = () => {
        flushSync(() => root.render(<EngineApp scene={scene} />));
        renderedVisibleKey = currentVisibleIds.join("\u0000");
    };
    const scheduleViewportVisibilityRender = () => {
        if (viewportRenderFrame) return;
        viewportRenderFrame = requestAnimationFrame(() => {
            viewportRenderFrame = 0;
            const rect = mount.getBoundingClientRect();
            const size = { width: rect.width, height: rect.height };
            const nextVisibleKey = visibleNodesFor(scene, size).map(node => node.id).join("\u0000");
            if (nextVisibleKey !== renderedVisibleKey) draw();
        });
    };
    draw();
    window.CanvasEngine = {
        active: true,
        render(nodes, viewport) {
            for (const node of nodes) {
                const record = records.get(node.id);
                if (!record || record.node !== node || record.revision !== window.CanvasEngineBridge?.nodeRevision(node) || invalidated.has(node.id)) {
                    nodeVersions.set(node.id, (nodeVersions.get(node.id) || 0) + 1);
                } else window.CanvasEngineBridge?.syncNode(node, record.element);
            }
            const ids = new Set(nodes.map(node => node.id));
            for (const id of nodeVersions.keys()) if (!ids.has(id)) nodeVersions.delete(id);
            for (const id of invalidated) if (!ids.has(id)) invalidated.delete(id);
            scene = { ...scene, nodes: nodes.slice(), viewport: { ...viewport }, epoch: scene.epoch + 1 };
            syncInverseScale(scene.viewport);
            draw();
        },
        patchNodes(nodes, ids, viewport) {
            const dirty = new Set([...ids, ...invalidated]);
            const byId = new Map(nodes.map(node => [node.id, node]));
            for (const id of dirty) {
                if (byId.has(id)) nodeVersions.set(id, (nodeVersions.get(id) || 0) + 1);
            }
            scene = { ...scene, nodes: nodes.slice(), viewport: { ...viewport }, epoch: scene.epoch + 1 };
            syncInverseScale(scene.viewport);
            draw();
        },
        updateViewport(viewport) {
            if (scene.viewport.x === viewport.x && scene.viewport.y === viewport.y && scene.viewport.k === viewport.k) return;
            scene = { ...scene, viewport: { ...viewport } };
            // Dragging only moves the world in most frames. Avoid a synchronous React
            // commit until crossing a virtualized node boundary actually changes DOM.
            applyViewportTransform(scene.viewport);
            scheduleViewportVisibilityRender();
        },
        updateGeometry(ids) {
            if (spatialNodes.source === scene.nodes) spatialNodes.update(ids);
        },
        refreshVisibility(ids) {
            // Node content can change its intrinsic height after mount (for example,
            // an output grid receiving more results) without a viewport change.
            if (spatialNodes.source === scene.nodes) spatialNodes.update(ids || scene.nodes.map(node => node.id));
            scene = { ...scene, epoch: scene.epoch + 1 };
            draw();
        },
        updateTool(tool) {
            scene = { ...scene, tool };
            draw();
        },
        updatePanButton(panButton) {
            scene = { ...scene, panButton };
            draw();
        },
        visibleIds() { return currentVisibleIds.slice(); },
        invalidate(ids) { ids.forEach(id => invalidated.add(id)); },
        stats() { return { cached: records.size, mounted: currentVisibleIds.length }; },
        clear() {
            if (viewportRenderFrame) cancelAnimationFrame(viewportRenderFrame);
            viewportRenderFrame = 0;
            scene = { ...scene, nodes: [], epoch: scene.epoch + 1 };
            draw();
            for (const id of records.keys()) disposeRecord(id);
            nodeVersions.clear();
            invalidated.clear();
        },
    };
}
