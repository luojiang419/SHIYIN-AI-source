"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

import { canvasThemes, type CanvasBackgroundMode } from "./canvas-theme";
import { useThemeStore } from "./theme-store";
import type { ViewportTransform } from "./types";

type InfiniteCanvasProps = {
    containerRef: React.RefObject<HTMLDivElement | null>;
    viewport: ViewportTransform;
    tool: "select" | "pan";
    panButton: "primary" | "middle";
    backgroundMode?: CanvasBackgroundMode;
    onViewportChange: (viewport: ViewportTransform) => void;
    onCanvasMouseDown?: (event: React.PointerEvent<HTMLDivElement>) => void;
    onCanvasDeselect?: () => void;
    onCanvasDoubleClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
    onContextMenu?: (event: React.MouseEvent) => void;
    onDrop?: (event: React.DragEvent<HTMLDivElement>) => void;
    children: React.ReactNode;
};

// 下限与经典画布“适应全部”的 0.06 一致，适应全部后滚轮不会把视口弹回更大比例。
const minScale = 0.06;
const maxScale = 4;
// 常见鼠标单格 deltaY=100 时约 ±8%，接近旧版固定 ×0.92/×1.08 的手感。
const wheelZoomRate = 0.0008;
// 已在范围外（旧视口或其他入口写入）时只允许向范围内收敛，不在第一格突然跳变。
function clampScale(next: number, current: number) {
    return Math.max(Math.min(minScale, current), Math.min(Math.max(maxScale, current), next));
}

export function InfiniteCanvas({ containerRef, viewport, tool, panButton, backgroundMode = "lines", onViewportChange, onCanvasMouseDown, onCanvasDeselect, onCanvasDoubleClick, onContextMenu, onDrop, children }: InfiniteCanvasProps) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    const panState = useRef({
        isPanning: false,
        startX: 0,
        startY: 0,
        initialX: 0,
        initialY: 0,
        hasMoved: false,
        startedOnBackground: false,
    });
    // The bridge applies viewport changes directly to the DOM between React renders.
    // Keep interaction math aligned with that latest viewport instead of stale props.
    const viewportRef = useRef(viewport);
    const scaleRef = useRef(viewport.k);
    const frameRef = useRef<number | null>(null);
    const nextViewportRef = useRef<ViewportTransform | null>(null);
    const temporaryPanKeys = useRef({ space: false, control: false });
    const [isTemporaryPanPressed, setIsTemporaryPanPressed] = useState(false);
    const [isPanning, setIsPanning] = useState(false);

    const resolveActiveTool = (controlPressed: boolean, spacePressed: boolean) => {
        if (spacePressed) return "pan";
        if (tool === "pan") return controlPressed ? "select" : "pan";
        return panButton === "primary"
            ? (controlPressed ? "select" : "pan")
            : (controlPressed ? "pan" : "select");
    };

    useEffect(() => {
        viewportRef.current = viewport;
        scaleRef.current = viewport.k;
    }, [viewport]);

    const viewportChangeRef = useRef(onViewportChange);
    viewportChangeRef.current = onViewportChange;
    const publishViewport = useCallback((nextViewport: ViewportTransform) => {
        viewportRef.current = nextViewport;
        scaleRef.current = nextViewport.k;
        viewportChangeRef.current(nextViewport);
    }, []);

    useEffect(
        () => () => {
            if (frameRef.current) cancelAnimationFrame(frameRef.current);
            if (wheelRef.current.frame) cancelAnimationFrame(wheelRef.current.frame);
        },
        [],
    );

    useEffect(() => {
        const isEditableTarget = (event: KeyboardEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            return event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLSelectElement || Boolean(target?.closest("[contenteditable='true']"));
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.code !== "Space" && event.code !== "ControlLeft" && event.code !== "ControlRight" && event.code !== "MetaLeft" && event.code !== "MetaRight") return;
            if (isEditableTarget(event)) return;
            if (event.code === "Space") event.preventDefault();
            if (event.code === "Space") temporaryPanKeys.current.space = true;
            else temporaryPanKeys.current.control = true;
            setIsTemporaryPanPressed(true);
        };

        const handleKeyUp = (event: KeyboardEvent) => {
            if (event.code !== "Space" && event.code !== "ControlLeft" && event.code !== "ControlRight" && event.code !== "MetaLeft" && event.code !== "MetaRight") return;
            if (event.code === "Space" && !isEditableTarget(event)) event.preventDefault();
            // Ctrl 与空格都可临时切换工具；只在两者都松开后才恢复。
            if (event.code === "Space") temporaryPanKeys.current.space = false;
            else temporaryPanKeys.current.control = false;
            setIsTemporaryPanPressed(temporaryPanKeys.current.space || temporaryPanKeys.current.control);
        };

        const handleBlur = () => {
            temporaryPanKeys.current = { space: false, control: false };
            setIsTemporaryPanPressed(false);
            panState.current.isPanning = false;
            setIsPanning(false);
            document.body.style.cursor = "";
        };

        window.addEventListener("keydown", handleKeyDown);
        window.addEventListener("keyup", handleKeyUp);
        window.addEventListener("blur", handleBlur);
        return () => {
            window.removeEventListener("keydown", handleKeyDown);
            window.removeEventListener("keyup", handleKeyUp);
            window.removeEventListener("blur", handleBlur);
        };
    }, []);

    // 触控板一帧会派发多次 wheel：累加 deltaY，每帧只测量并提交一次视口。
    const wheelRef = useRef({ deltaY: 0, clientX: 0, clientY: 0, frame: 0 });
    const handleWheel = useCallback((event: React.WheelEvent<HTMLDivElement> | WheelEvent) => {
        const target = event.target instanceof Element ? event.target : null;
        if (event instanceof WheelEvent) {
            if (!event.ctrlKey || !containerRef.current?.contains(target)) return;
            event.preventDefault();
            event.stopPropagation();
        } else if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;

        const wheel = wheelRef.current;
        // 行/页模式换算成像素，使不同设备的单格步长一致。
        const unit = event.deltaMode === 1 ? 33 : event.deltaMode === 2 ? (containerRef.current?.clientHeight || 800) : 1;
        wheel.deltaY += event.deltaY * unit;
        wheel.clientX = event.clientX;
        wheel.clientY = event.clientY;
        if (wheel.frame) return;
        wheel.frame = requestAnimationFrame(() => {
            wheel.frame = 0;
            const deltaY = wheel.deltaY;
            wheel.deltaY = 0;
            const currentViewport = viewportRef.current;
            const newScale = currentViewport.k > 0 ? clampScale(currentViewport.k * Math.exp(-deltaY * wheelZoomRate), currentViewport.k) : 1;
            if (newScale === currentViewport.k) return;
            const rect = containerRef.current?.getBoundingClientRect();
            if (!rect) return;

            const mouseX = wheel.clientX - rect.left;
            const mouseY = wheel.clientY - rect.top;
            const worldX = (mouseX - currentViewport.x) / currentViewport.k;
            const worldY = (mouseY - currentViewport.y) / currentViewport.k;

            publishViewport({
                x: mouseX - worldX * newScale,
                y: mouseY - worldY * newScale,
                k: newScale,
            });
        });
    }, [containerRef, publishViewport]);

    const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        const activeTool = resolveActiveTool(
            event.ctrlKey || event.metaKey || temporaryPanKeys.current.control,
            temporaryPanKeys.current.space,
        );
        const isBackgroundClick = !target?.closest("[data-node-id],[data-connection-id],.node[data-id],.link-hit[data-connection-id]");
        const shouldPan = isBackgroundClick && (activeTool === "pan" ? event.button === 0 : event.button === 1);
        if (activeTool === "pan" && (!target || !event.currentTarget.contains(target))) return;
        if (target?.closest("[data-canvas-no-zoom]") && activeTool !== "pan") return;
        if (target?.closest("[data-connection-create-menu]")) return;
        if (event.button === 0 && isBackgroundClick && document.activeElement instanceof HTMLElement && (document.activeElement.isContentEditable || document.activeElement instanceof HTMLMediaElement)) document.activeElement.blur();

        if (shouldPan) {
            const currentViewport = viewportRef.current;
            event.preventDefault();
            event.stopPropagation();
            event.currentTarget.setPointerCapture(event.pointerId);
            panState.current = {
                isPanning: true,
                startX: event.clientX,
                startY: event.clientY,
                initialX: currentViewport.x,
                initialY: currentViewport.y,
                hasMoved: false,
                startedOnBackground: isBackgroundClick,
            };
            setIsPanning(true);
            document.body.style.cursor = "grabbing";
            return;
        }

        if (event.button === 0 && isBackgroundClick && onCanvasMouseDown) {
            event.preventDefault();
            event.currentTarget.setPointerCapture(event.pointerId);
            onCanvasMouseDown(event);
        }
    };

    const handleDoubleClick = (event: React.MouseEvent<HTMLDivElement>) => {
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest("[data-canvas-no-zoom],[data-node-id],[data-connection-id],[data-connection-create-menu]")) return;
        onCanvasDoubleClick?.(event);
    };

    useEffect(() => {
        const handlePointerMove = (event: PointerEvent) => {
            if (!panState.current.isPanning) return;
            if (event.buttons === 0) {
                panState.current.isPanning = false;
                setIsPanning(false);
                document.body.style.cursor = "";
                return;
            }
            const dx = event.clientX - panState.current.startX;
            const dy = event.clientY - panState.current.startY;
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                panState.current.hasMoved = true;
            }

            nextViewportRef.current = {
                x: panState.current.initialX + dx,
                y: panState.current.initialY + dy,
                k: scaleRef.current,
            };
            if (frameRef.current) return;
            frameRef.current = requestAnimationFrame(() => {
                frameRef.current = null;
                if (nextViewportRef.current) publishViewport(nextViewportRef.current);
            });
        };

        const handlePointerUp = () => {
            if (!panState.current.isPanning) return;

            if (!panState.current.hasMoved && panState.current.startedOnBackground) {
                onCanvasDeselect?.();
            }
            panState.current.isPanning = false;
            setIsPanning(false);
            document.body.style.cursor = "";
        };

        window.addEventListener("pointermove", handlePointerMove);
        window.addEventListener("pointerup", handlePointerUp);
        window.addEventListener("pointercancel", handlePointerUp);
        return () => {
            window.removeEventListener("pointermove", handlePointerMove);
            window.removeEventListener("pointerup", handlePointerUp);
            window.removeEventListener("pointercancel", handlePointerUp);
            document.body.style.cursor = "";
        };
    }, [onCanvasDeselect, publishViewport]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        const preventWheelScroll = (event: WheelEvent) => {
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest("[data-canvas-no-zoom],.ant-modal,.ant-popover,.ant-dropdown,.ant-select-dropdown,.ant-picker-dropdown")) return;
            event.preventDefault();
        };
        container.addEventListener("wheel", preventWheelScroll, { passive: false });
        document.addEventListener("wheel", handleWheel, { capture: true, passive: false });
        return () => {
            container.removeEventListener("wheel", preventWheelScroll);
            document.removeEventListener("wheel", handleWheel, true);
        };
    }, [containerRef, handleWheel]);

    const activeTool = resolveActiveTool(temporaryPanKeys.current.control, temporaryPanKeys.current.space);
    const cursor = isPanning ? "grabbing" : activeTool === "pan" ? "grab" : undefined;

    return (
        <div
            ref={containerRef}
            className={`relative h-full w-full select-none overflow-hidden ${activeTool === "pan" || isPanning ? "[&_*]:!cursor-[inherit]" : ""}`}
            style={{ background: theme.canvas.background, cursor, position: "relative", width: "100%", height: "100%", overflow: "hidden" }}
            onPointerDown={activeTool === "pan" ? undefined : handlePointerDown}
            onPointerDownCapture={activeTool === "pan" ? handlePointerDown : undefined}
            onDoubleClick={handleDoubleClick}
            onWheel={handleWheel}
            onContextMenu={onContextMenu}
            onDragOver={(event) => event.preventDefault()}
            onDrop={onDrop}
        >
            <CanvasGrid viewport={viewport} mode={backgroundMode} />
            <div
                id="world"
                className="world absolute origin-top-left"
                style={{ transform: `translate(${viewport.x}px, ${viewport.y}px) scale(${viewport.k})` }}
            >
                {children}
            </div>
        </div>
    );
}

function CanvasGrid({ viewport, mode }: { viewport: ViewportTransform; mode: CanvasBackgroundMode }) {
    const theme = canvasThemes[useThemeStore((state) => state.theme)];
    if (mode === "blank") return null;

    const gridSize = 48 * viewport.k;
    const x = viewport.x % gridSize;
    const y = viewport.y % gridSize;
    const dotSize = viewport.k < 0.12 ? 0.8 : 1.15;
    const backgroundImage =
        mode === "dots" ? `radial-gradient(circle, ${theme.canvas.dot} ${dotSize}px, transparent ${dotSize + 0.2}px)` : `linear-gradient(${theme.canvas.line} 1px, transparent 1px), linear-gradient(90deg, ${theme.canvas.line} 1px, transparent 1px)`;

    return (
        <div
            className="pointer-events-none absolute inset-0 opacity-40"
            style={{
                backgroundImage,
                backgroundSize: `${gridSize}px ${gridSize}px`,
                backgroundPosition: `${x}px ${y}px`,
            }}
        />
    );
}
