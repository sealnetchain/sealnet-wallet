import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  animate,
  createScope,
  createTimeline,
  stagger,
  svg,
  type Scope,
  type Timeline,
} from "animejs";
import type { IntensityPreset } from "../lib/config";
import type { OverviewBlockSummary } from "../lib/explorer-api";

interface BlockchainVisualProps {
  isMining: boolean;
  isPaused: boolean;
  isHidden: boolean;
  gpuMode: IntensityPreset;
  acceptedShares: number;
  blockHeight: number;
  latestBlocks?: OverviewBlockSummary[];
  onInspectBlock?: (blockHeight: number) => void;
}

interface CubeCenter {
  cx: number;
  cy: number;
  baseOpacity: number;
}

const STACK_CX = 166;
const RX = 56;
const RY = 24;
const DEPTH = 38;

// Exact isometric flush stacking: each upper block sits directly on top of the one below (step = DEPTH).
const CONFIRMED_BLOCKS: CubeCenter[] = [
  { cx: STACK_CX, cy: 314, baseOpacity: 0.48 },
  { cx: STACK_CX, cy: 276, baseOpacity: 0.58 },
  { cx: STACK_CX, cy: 238, baseOpacity: 0.68 },
  { cx: STACK_CX, cy: 200, baseOpacity: 0.78 },
  { cx: STACK_CX, cy: 162, baseOpacity: 0.89 },
  { cx: STACK_CX, cy: 124, baseOpacity: 1.0 },
];

const TIP_BLOCK: CubeCenter = { cx: STACK_CX, cy: 86, baseOpacity: 1.0 };
const TIP_SLOT_IDX = CONFIRMED_BLOCKS.length;
const TOTAL_SLOTS = CONFIRMED_BLOCKS.length + 1;

function cubePolygons(cx: number, cy: number) {
  const top = `${cx},${cy - RY} ${cx + RX},${cy} ${cx},${cy + RY} ${cx - RX},${cy}`;
  const left = `${cx - RX},${cy} ${cx},${cy + RY} ${cx},${cy + RY + DEPTH} ${cx - RX},${cy + DEPTH}`;
  const right = `${cx + RX},${cy} ${cx},${cy + RY} ${cx},${cy + RY + DEPTH} ${cx + RX},${cy + DEPTH}`;
  return { top, left, right };
}

function getSpeedForMode(mode: IntensityPreset): number {
  if (mode === "eco") return 0.7;
  if (mode === "max") return 1.35;
  return 1.0;
}

export const BlockchainVisual = memo(function BlockchainVisual({
  isMining,
  isPaused,
  isHidden,
  gpuMode,
  acceptedShares,
  blockHeight,
  latestBlocks = [],
  onInspectBlock,
}: BlockchainVisualProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scopeRef = useRef<Scope | null>(null);
  const hashTimelineRef = useRef<Timeline | null>(null);
  const idleBreatherRef = useRef<ReturnType<typeof animate> | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [pinnedIdx, setPinnedIdx] = useState<number | null>(null);

  const prevSharesRef = useRef(acceptedShares);
  const prevHeightRef = useRef(blockHeight);
  const prevMiningRef = useRef(isMining);
  const hasStackedInitialRef = useRef(false);

  const isActiveHashing = isMining && !isPaused && !isHidden;

  const nodeBlocks = useMemo(() => {
    const byHeight = new Map<number, { block: OverviewBlockSummary; deltaSec: number | null }>();
    for (let i = 0; i < latestBlocks.length; i++) {
      const cur = latestBlocks[i];
      const prev = latestBlocks[i + 1];
      const deltaSec =
        prev && cur.time > 0 && prev.time > 0
          ? Math.max(1, cur.time - prev.time)
          : null;
      byHeight.set(cur.height, { block: cur, deltaSec });
    }

    // Indices 0..TIP_SLOT_IDX-1 map to CONFIRMED_BLOCKS (oldest -> newer), TIP_SLOT_IDX maps to TIP_BLOCK
    return Array.from({ length: TOTAL_SLOTS }, (_, slotIdx) => {
      const offsetFromTip = TIP_SLOT_IDX - slotIdx;
      const height = blockHeight > offsetFromTip ? blockHeight - offsetFromTip : 0;
      const meta = height > 0 ? byHeight.get(height) : undefined;
      return {
        slotIdx,
        height,
        isTip: slotIdx === TIP_SLOT_IDX,
        hash: meta?.block.hash ?? "",
        txCount: meta?.block.txCount,
        deltaSec: meta?.deltaSec ?? null,
      };
    });
  }, [blockHeight, latestBlocks]);

  const activeSlotIdx = hoveredIdx !== null ? hoveredIdx : pinnedIdx;
  const activeHoveredNode =
    activeSlotIdx !== null ? nodeBlocks[activeSlotIdx] ?? null : null;

  // Initialize Anime.js v4/v5 Scope once on mount with strict cleanup
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;

    const scope = createScope({ root }).add((s) => {
      const motionPath = svg.createMotionPath("#sealnet-ledger-spine");

      const hashTl = createTimeline({
        loop: true,
        autoplay: false,
      })
        .add(
          ".ledger-link",
          {
            strokeDashoffset: [0, -72],
            duration: 2400,
            ease: "linear",
          },
          0
        )
        .add(
          ".data-packet",
          {
            translateX: motionPath.translateX,
            translateY: motionPath.translateY,
            opacity: [
              { to: 0, duration: 0 },
              { to: 1, duration: 180 },
              { to: 1, duration: 960 },
              { to: 0, duration: 180 },
            ],
            scale: [
              { to: 0.7, duration: 0 },
              { to: 1.08, duration: 660 },
              { to: 0.75, duration: 660 },
            ],
            duration: 1320,
            ease: "inOutQuad",
          },
          stagger(360)
        );

      hashTimelineRef.current = hashTl;

      const idleAnim = animate(".tip-breathe-target", {
        opacity: [0.68, 1],
        duration: 3200,
        alternate: true,
        loop: true,
        ease: "inOutSine",
        autoplay: false,
      });
      idleBreatherRef.current = idleAnim;

      s?.add("stackSequentially", () => {
        animate(".stack-layer", {
          translateY: [-44, 0],
          opacity: [0, 1],
          duration: 540,
          delay: stagger(115),
          ease: "outCubic",
        });
      });

      s?.add("pulseShare", () => {
        animate(".tip-pulse-ring", {
          scale: [0.92, 1.42],
          opacity: [0.95, 0],
          duration: 620,
          ease: "outCubic",
        });
        animate(".tip-wireframe", {
          opacity: [1, 0.55, 1],
          duration: 380,
          ease: "outQuad",
        });
      });

      s?.add("shiftChain", () => {
        animate(".chain-shift-group", {
          translateY: [-DEPTH, 0],
          duration: 560,
          ease: "outCubic",
        });
        animate(".tip-block-group", {
          translateY: [-52, 0],
          opacity: [0.15, 1],
          duration: 620,
          ease: "outCubic",
        });
      });
    });

    scopeRef.current = scope;

    return () => {
      hashTimelineRef.current = null;
      idleBreatherRef.current = null;
      scopeRef.current = null;
      scope.revert();
    };
  }, []);

  // Switch between Active Hashing, Idle Breathe, and Paused/Hidden states
  useEffect(() => {
    const hashTl = hashTimelineRef.current;
    const idleAnim = idleBreatherRef.current;
    if (!hashTl || !idleAnim) return;

    if (isHidden) {
      hashTl.pause();
      idleAnim.pause();
      return;
    }

    if (isActiveHashing) {
      idleAnim.pause();
      hashTl.speed = getSpeedForMode(gpuMode);
      hashTl.play();
    } else {
      hashTl.pause();
      idleAnim.play();
    }
  }, [isActiveHashing, isHidden, gpuMode]);

  // Smoothly stack blocks one by one vertically on first reveal or when starting mining
  useEffect(() => {
    if (isHidden) {
      prevMiningRef.current = isMining;
      return;
    }
    const justStartedMining = isMining && !prevMiningRef.current;
    if (!hasStackedInitialRef.current || justStartedMining) {
      hasStackedInitialRef.current = true;
      scopeRef.current?.methods.stackSequentially?.();
    }
    prevMiningRef.current = isMining;
  }, [isHidden, isMining]);

  // Share Accepted -> crisp gold ring pulse on active tip block
  useEffect(() => {
    if (!isActiveHashing) {
      prevSharesRef.current = acceptedShares;
      return;
    }
    if (acceptedShares > prevSharesRef.current) {
      scopeRef.current?.methods.pulseShare?.();
    }
    prevSharesRef.current = acceptedShares;
  }, [acceptedShares, isActiveHashing]);

  // New Block Mined -> shift chain down one isometric step & lock new tip
  useEffect(() => {
    if (
      !isHidden &&
      blockHeight > 0 &&
      prevHeightRef.current > 0 &&
      blockHeight > prevHeightRef.current
    ) {
      scopeRef.current?.methods.shiftChain?.();
    }
    if (blockHeight > 0) {
      prevHeightRef.current = blockHeight;
    }
  }, [blockHeight, isHidden]);

  const tipGeom = cubePolygons(TIP_BLOCK.cx, TIP_BLOCK.cy);
  const tipNode = nodeBlocks[TIP_SLOT_IDX];

  return (
    <div
      ref={rootRef}
      className="relative flex h-full min-h-0 w-full max-w-[600px] flex-col items-center justify-center select-none"
    >
      <svg
        viewBox="0 0 430 400"
        className="min-h-0 w-full flex-1 max-h-[540px]"
        preserveAspectRatio="xMidYMid meet"
        role="img"
        aria-label="SealNet Vertical Stacked Blockchain"
      >
        {/* Isometric Pedestal Base Under Bottom Block */}
        <g pointerEvents="none">
          <polygon
            points={`${STACK_CX},${352 - 28} ${STACK_CX + 74},352 ${STACK_CX},${352 + 28} ${STACK_CX - 74},352`}
            fill="none"
            stroke="#22C55E"
            strokeOpacity="0.22"
            strokeWidth="0.9"
            strokeDasharray="3 5"
          />
          <polygon
            points={`${STACK_CX},${352 - 36} ${STACK_CX + 94},352 ${STACK_CX},${352 + 36} ${STACK_CX - 94},352`}
            fill="none"
            stroke="#22C55E"
            strokeOpacity="0.1"
            strokeWidth="0.75"
          />
          <line
            x1={STACK_CX}
            y1="20"
            x2={STACK_CX}
            y2="392"
            stroke="#22C55E"
            strokeOpacity="0.12"
            strokeWidth="1"
            strokeDasharray="2 6"
          />
        </g>

        {/* Continuous Front-Ridge Motion Path for Rising Data Packets */}
        <path
          id="sealnet-ledger-spine"
          d={`M ${STACK_CX} ${CONFIRMED_BLOCKS[0].cy + RY + DEPTH} L ${STACK_CX} ${TIP_BLOCK.cy + RY} L ${STACK_CX} ${TIP_BLOCK.cy}`}
          fill="none"
          stroke="none"
        />

        {/* Chain Shift Wrapper (glides down cleanly by 1 block height when a new block seals) */}
        <g className="chain-shift-group">
          {/* 4 Flush-Stacked Confirmed Isometric Blocks (Bottom -> Top) */}
          {CONFIRMED_BLOCKS.map((blk, i) => {
            const { top, left, right } = cubePolygons(blk.cx, blk.cy);
            const node = nodeBlocks[i];
            const isHovered = activeSlotIdx === i;
            const clickable = node.height > 0;
            const leaderY = blk.cy + RY * 0.5 + DEPTH * 0.5;
            return (
              <g
                key={`blk-${i}`}
                role={clickable ? "button" : undefined}
                tabIndex={clickable ? 0 : undefined}
                aria-label={
                  node.height > 0
                    ? `Pin details for Block #${node.height.toLocaleString()}`
                    : undefined
                }
                onMouseEnter={() => setHoveredIdx(i)}
                onMouseLeave={() => setHoveredIdx((cur) => (cur === i ? null : cur))}
                onFocus={() => setHoveredIdx(i)}
                onBlur={() => setHoveredIdx((cur) => (cur === i ? null : cur))}
                onClick={() => {
                  if (clickable) {
                    setPinnedIdx((cur) => (cur === i ? null : i));
                  }
                }}
                onKeyDown={(e) => {
                  if (clickable && (e.key === "Enter" || e.key === " ")) {
                    e.preventDefault();
                    setPinnedIdx((cur) => (cur === i ? null : i));
                  }
                }}
                className={`stack-layer ${clickable ? "cursor-pointer outline-none" : "outline-none"}`}
              >
                <g opacity={isHovered ? 1 : blk.baseOpacity}>
                  {/* Left Face */}
                  <polygon
                    points={left}
                    fill={isHovered ? "#14382A" : "#0F2B20"}
                    stroke={isHovered ? "#34D399" : "#22C55E"}
                    strokeOpacity={isHovered ? "0.85" : "0.42"}
                    strokeWidth={isHovered ? "1.6" : "1.1"}
                    strokeLinejoin="round"
                  />
                  {/* Right Face */}
                  <polygon
                    points={right}
                    fill={isHovered ? "#0E291F" : "#0A1E16"}
                    stroke={isHovered ? "#34D399" : "#22C55E"}
                    strokeOpacity={isHovered ? "0.7" : "0.34"}
                    strokeWidth={isHovered ? "1.6" : "1.1"}
                    strokeLinejoin="round"
                  />
                  {/* Top Face (visible cleanly during drop-in animation) */}
                  <polygon
                    points={top}
                    fill={isHovered ? "#215742" : "#194232"}
                    stroke={isHovered ? "#6EE7B7" : "#22C55E"}
                    strokeOpacity={isHovered ? "0.95" : "0.55"}
                    strokeWidth={isHovered ? "1.7" : "1.2"}
                    strokeLinejoin="round"
                  />
                  {/* Front-Left Layer Hash Accent + Node Dot */}
                  <line
                    x1={blk.cx - RX + 10}
                    y1={blk.cy + DEPTH * 0.56}
                    x2={blk.cx - 10}
                    y2={blk.cy + RY + DEPTH * 0.36}
                    stroke="#22C55E"
                    strokeOpacity="0.45"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                  <circle
                    cx={blk.cx - RX + 6}
                    cy={blk.cy + DEPTH * 0.48}
                    r="1.4"
                    fill="#34D399"
                    opacity="0.7"
                  />
                  {/* Front-Right Recessed Seam Glyph */}
                  <line
                    x1={blk.cx + 10}
                    y1={blk.cy + RY + DEPTH * 0.36}
                    x2={blk.cx + RX - 10}
                    y2={blk.cy + DEPTH * 0.56}
                    stroke="#22C55E"
                    strokeOpacity="0.32"
                    strokeWidth="1.1"
                    strokeLinecap="round"
                  />

                  {/* Architectural Leader Line + Block Label */}
                  {node.height > 0 && (
                    <g>
                      <line
                        x1={blk.cx + RX + 4}
                        y1={leaderY}
                        x2={blk.cx + RX + 32}
                        y2={leaderY}
                        stroke={isHovered ? "#34D399" : "#22C55E"}
                        strokeOpacity={isHovered ? "0.85" : "0.35"}
                        strokeWidth="1"
                        strokeDasharray={isHovered ? undefined : "2 2"}
                      />
                      <circle
                        cx={blk.cx + RX + 32}
                        cy={leaderY}
                        r="1.6"
                        fill={isHovered ? "#34D399" : "#22C55E"}
                        opacity={isHovered ? 0.95 : 0.55}
                      />
                      <text
                        x={blk.cx + RX + 40}
                        y={leaderY + 3.5}
                        fill={isHovered ? "#F8FAFC" : "#94A3B8"}
                        fontSize="10.5"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
                        fontWeight={isHovered ? "700" : "600"}
                      >
                        #{node.height.toLocaleString()}
                        {node.txCount !== undefined ? ` · ${node.txCount} tx` : ""}
                      </text>
                    </g>
                  )}
                </g>
              </g>
            );
          })}

          {/* Dashed Ledger Seam Climbing the Front Ridge of the Stacked Column */}
          <line
            className="ledger-link"
            x1={STACK_CX}
            y1={CONFIRMED_BLOCKS[0].cy + RY + DEPTH - 2}
            x2={STACK_CX}
            y2={TIP_BLOCK.cy + RY + 2}
            stroke="#10B981"
            strokeWidth="1.4"
            strokeDasharray="4 5"
            strokeLinecap="round"
            opacity="0.55"
            pointerEvents="none"
          />
        </g>

        {/* Active Top Tip Block Sitting Flush at the Crown (drops smoothly in last) */}
        <g
          className={`stack-layer tip-block-group outline-none ${
            tipNode.height > 0 ? "cursor-pointer" : ""
          }`}
          role={tipNode.height > 0 ? "button" : undefined}
          tabIndex={tipNode.height > 0 ? 0 : undefined}
          aria-label={
            tipNode.height > 0
              ? `Pin details for Tip Block #${tipNode.height.toLocaleString()}`
              : undefined
          }
          onMouseEnter={() => setHoveredIdx(TIP_SLOT_IDX)}
          onMouseLeave={() =>
            setHoveredIdx((cur) => (cur === TIP_SLOT_IDX ? null : cur))
          }
          onFocus={() => setHoveredIdx(TIP_SLOT_IDX)}
          onBlur={() =>
            setHoveredIdx((cur) => (cur === TIP_SLOT_IDX ? null : cur))
          }
          onClick={() => {
            if (tipNode.height > 0) {
              setPinnedIdx((cur) =>
                cur === TIP_SLOT_IDX ? null : TIP_SLOT_IDX
              );
            }
          }}
          onKeyDown={(e) => {
            if (
              tipNode.height > 0 &&
              (e.key === "Enter" || e.key === " ")
            ) {
              e.preventDefault();
              setPinnedIdx((cur) =>
                cur === TIP_SLOT_IDX ? null : TIP_SLOT_IDX
              );
            }
          }}
          style={{
            transformOrigin: `${TIP_BLOCK.cx}px ${TIP_BLOCK.cy}px`,
          }}
        >
          {/* Minimal Corner Framing Brackets Around Active Tip */}
          <g
            stroke="#F59E0B"
            strokeOpacity={activeSlotIdx === TIP_SLOT_IDX ? "0.8" : "0.42"}
            strokeWidth="1.1"
            fill="none"
            strokeLinecap="round"
          >
            <polyline
              points={`${TIP_BLOCK.cx - RX - 10},${TIP_BLOCK.cy - 2} ${TIP_BLOCK.cx - RX - 10},${TIP_BLOCK.cy - RY - 8} ${TIP_BLOCK.cx - RX + 4},${TIP_BLOCK.cy - RY - 8}`}
            />
            <polyline
              points={`${TIP_BLOCK.cx + RX - 4},${TIP_BLOCK.cy - RY - 8} ${TIP_BLOCK.cx + RX + 10},${TIP_BLOCK.cy - RY - 8} ${TIP_BLOCK.cx + RX + 10},${TIP_BLOCK.cy - 2}`}
            />
          </g>

          <g className="tip-breathe-target">
            {/* Left Face */}
            <polygon
              points={tipGeom.left}
              fill={activeSlotIdx === TIP_SLOT_IDX ? "#1A392B" : "#142C21"}
              stroke="#F59E0B"
              strokeOpacity={activeSlotIdx === TIP_SLOT_IDX ? "0.95" : "0.8"}
              strokeWidth={activeSlotIdx === TIP_SLOT_IDX ? "1.8" : "1.45"}
              strokeLinejoin="round"
            />
            {/* Right Face */}
            <polygon
              points={tipGeom.right}
              fill={activeSlotIdx === TIP_SLOT_IDX ? "#122B20" : "#0D1F17"}
              stroke="#F59E0B"
              strokeOpacity={activeSlotIdx === TIP_SLOT_IDX ? "0.85" : "0.65"}
              strokeWidth={activeSlotIdx === TIP_SLOT_IDX ? "1.8" : "1.45"}
              strokeLinejoin="round"
            />
            {/* Top Face */}
            <polygon
              className="tip-wireframe"
              points={tipGeom.top}
              fill={activeSlotIdx === TIP_SLOT_IDX ? "#254E3A" : "#1D3E2E"}
              stroke={activeSlotIdx === TIP_SLOT_IDX ? "#FDE68A" : "#FBBF24"}
              strokeWidth={activeSlotIdx === TIP_SLOT_IDX ? "2.2" : "1.85"}
              strokeLinejoin="round"
            />

            {/* Isometric SealNet Geometric Emblem Inside Tip Top Face */}
            <g strokeLinejoin="round" strokeLinecap="round">
              <polygon
                points={`${TIP_BLOCK.cx},${TIP_BLOCK.cy - 12} ${TIP_BLOCK.cx + 28},${TIP_BLOCK.cy} ${TIP_BLOCK.cx},${TIP_BLOCK.cy + 12} ${TIP_BLOCK.cx - 28},${TIP_BLOCK.cy}`}
                fill="#F59E0B"
                fillOpacity="0.16"
                stroke="#FBBF24"
                strokeWidth="1.2"
              />
              <polygon
                points={`${TIP_BLOCK.cx},${TIP_BLOCK.cy - 6} ${TIP_BLOCK.cx + 14},${TIP_BLOCK.cy} ${TIP_BLOCK.cx},${TIP_BLOCK.cy + 6} ${TIP_BLOCK.cx - 14},${TIP_BLOCK.cy}`}
                fill="#FBBF24"
                fillOpacity="0.9"
              />
              <line
                x1={TIP_BLOCK.cx - RX + 12}
                y1={TIP_BLOCK.cy + DEPTH * 0.56}
                x2={TIP_BLOCK.cx - 12}
                y2={TIP_BLOCK.cy + RY + DEPTH * 0.36}
                stroke="#FBBF24"
                strokeWidth="1.4"
                opacity="0.78"
              />
              <line
                x1={TIP_BLOCK.cx + 12}
                y1={TIP_BLOCK.cy + RY + DEPTH * 0.36}
                x2={TIP_BLOCK.cx + RX - 12}
                y2={TIP_BLOCK.cy + DEPTH * 0.56}
                stroke="#F59E0B"
                strokeWidth="1.4"
                opacity="0.6"
              />
            </g>
          </g>

          {/* Architectural Leader Line + Active Tip Label */}
          <g>
            <line
              x1={TIP_BLOCK.cx + RX + 12}
              y1={TIP_BLOCK.cy + RY * 0.5 + DEPTH * 0.5}
              x2={TIP_BLOCK.cx + RX + 32}
              y2={TIP_BLOCK.cy + RY * 0.5 + DEPTH * 0.5}
              stroke="#FBBF24"
              strokeOpacity={activeSlotIdx === TIP_SLOT_IDX ? "0.95" : "0.7"}
              strokeWidth="1.2"
            />
            <circle
              cx={TIP_BLOCK.cx + RX + 32}
              cy={TIP_BLOCK.cy + RY * 0.5 + DEPTH * 0.5}
              r="2.1"
              fill="#FBBF24"
            />
            <text
              x={TIP_BLOCK.cx + RX + 40}
              y={TIP_BLOCK.cy + RY * 0.5 + DEPTH * 0.5 + 3.5}
              fill="#FDE68A"
              fontSize="11"
              fontFamily="ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
              fontWeight="700"
            >
              {tipNode.height > 0
                ? `#${tipNode.height.toLocaleString()} · TIP`
                : "ACTIVE TIP"}
            </text>
          </g>
        </g>

        {/* Share Accepted Gold Ripple Ring Around Active Tip Block */}
        <polygon
          className="tip-pulse-ring"
          points={tipGeom.top}
          fill="none"
          stroke="#FBBF24"
          strokeWidth="2"
          strokeLinejoin="round"
          pointerEvents="none"
          style={{
            opacity: 0,
            transformOrigin: `${TIP_BLOCK.cx}px ${TIP_BLOCK.cy}px`,
          }}
        />

        {/* Traveling Gold Data Packets Rising Along Front Spine */}
        <g pointerEvents="none">
          {[0, 1, 2, 3].map((pIdx) => (
            <g
              key={`pkt-${pIdx}`}
              className="data-packet"
              style={{ opacity: 0, transformOrigin: "0px 0px" }}
            >
              <circle r="4.5" fill="#F59E0B" opacity="0.32" />
              <circle r="2.3" fill="#FBBF24" />
            </g>
          ))}
        </g>
      </svg>

      {/* Fixed-Height Interactive Block Metadata Caption (Zero Layout Shift) */}
      <div className="mt-1 flex h-6 items-center justify-center font-mono text-[11px] tabular-nums">
        {activeHoveredNode && activeHoveredNode.height > 0 ? (
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-0.5 ${
              activeHoveredNode.isTip
                ? "border-[#D4AF37]/45 bg-[#194232]/90 text-[#F3E5AB]"
                : "border-[#10B981]/35 bg-[#081913]/95 text-[#CBD5E1]"
            }`}
          >
            <strong className={activeHoveredNode.isTip ? "text-[#FBBF24]" : "text-[#10B981]"}>
              #{activeHoveredNode.height.toLocaleString()}
            </strong>
            {activeHoveredNode.txCount !== undefined && (
              <span>· {activeHoveredNode.txCount} tx</span>
            )}
            {activeHoveredNode.deltaSec !== null && (
              <span>· {activeHoveredNode.deltaSec}s solve</span>
            )}
            {activeHoveredNode.hash && (
              <span className="hidden text-[#94A3B8] sm:inline">
                · {activeHoveredNode.hash.slice(0, 8)}...
              </span>
            )}
            {onInspectBlock && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onInspectBlock(activeHoveredNode.height);
                }}
                className="cursor-pointer rounded px-1 text-[#D4AF37] hover:bg-[#D4AF37]/15 hover:text-[#FDE68A]"
                title="Open block in SealNet Explorer"
              >
                Explorer ↗
              </button>
            )}
            {pinnedIdx !== null && hoveredIdx === null && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setPinnedIdx(null);
                }}
                aria-label="Unpin block details"
                className="cursor-pointer text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                ×
              </button>
            )}
          </span>
        ) : blockHeight > 0 ? (
          <span className="text-[10px] tracking-wide text-[#94A3B8]/70">
            Hover or click a block to inspect details
          </span>
        ) : null}
      </div>
    </div>
  );
});
