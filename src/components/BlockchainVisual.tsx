import { memo, useEffect, useRef } from "react";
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

interface BlockchainVisualProps {
  isMining: boolean;
  isPaused: boolean;
  isHidden: boolean;
  gpuMode: IntensityPreset;
  acceptedShares: number;
  blockHeight: number;
}

interface CubeCenter {
  cx: number;
  cy: number;
  hashLabel: string;
}

const CONFIRMED_BLOCKS: CubeCenter[] = [
  { cx: 74, cy: 268, hashLabel: "0x8a" },
  { cx: 142, cy: 218, hashLabel: "0xb4" },
  { cx: 210, cy: 168, hashLabel: "0xd9" },
  { cx: 278, cy: 118, hashLabel: "0xf2" },
];

const TIP_BLOCK: CubeCenter = { cx: 346, cy: 68, hashLabel: "TIP" };

const RX = 32;
const RY = 17;
const DEPTH = 26;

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
}: BlockchainVisualProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scopeRef = useRef<Scope | null>(null);
  const hashTimelineRef = useRef<Timeline | null>(null);
  const idleBreatherRef = useRef<ReturnType<typeof animate> | null>(null);

  const prevSharesRef = useRef(acceptedShares);
  const prevHeightRef = useRef(blockHeight);

  const isActiveHashing = isMining && !isPaused && !isHidden;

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
        opacity: [0.55, 1],
        duration: 3500,
        alternate: true,
        loop: true,
        ease: "inOutSine",
        autoplay: false,
      });
      idleBreatherRef.current = idleAnim;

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
          translateX: [68, 0],
          translateY: [-50, 0],
          duration: 620,
          ease: "outCubic",
        });
        animate(".tip-block-group", {
          opacity: [0.25, 1],
          scale: [0.88, 1],
          duration: 520,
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

  return (
    <div
      ref={rootRef}
      className="relative flex w-full max-w-[480px] items-center justify-center select-none"
    >
      <svg
        viewBox="0 0 420 340"
        className="h-auto w-full max-h-[395px]"
        role="img"
        aria-label="SealNet Isometric Linked Blockchain"
      >
        {/* Subtle Isometric Floor Grid Lines */}
        <g opacity="0.22" stroke="#22C55E" strokeWidth="0.75">
          <line x1="28" y1="306" x2="388" y2="44" strokeDasharray="3 7" />
          <line x1="56" y1="322" x2="404" y2="68" strokeDasharray="2 8" />
        </g>

        {/* Continuous Motion Path Spine for Data Packets */}
        <path
          id="sealnet-ledger-spine"
          d={`M ${CONFIRMED_BLOCKS[0].cx} ${CONFIRMED_BLOCKS[0].cy} L ${CONFIRMED_BLOCKS[1].cx} ${CONFIRMED_BLOCKS[1].cy} L ${CONFIRMED_BLOCKS[2].cx} ${CONFIRMED_BLOCKS[2].cy} L ${CONFIRMED_BLOCKS[3].cx} ${CONFIRMED_BLOCKS[3].cy} L ${TIP_BLOCK.cx} ${TIP_BLOCK.cy}`}
          fill="none"
          stroke="none"
        />

        {/* Chain Shift Wrapper (glides down-left when a new block lands) */}
        <g className="chain-shift-group">
          {/* Dashed Vector Ledger Links Between Blocks */}
          <g>
            {[...CONFIRMED_BLOCKS, TIP_BLOCK].slice(0, -1).map((from, idx) => {
              const to = idx === 3 ? TIP_BLOCK : CONFIRMED_BLOCKS[idx + 1];
              return (
                <line
                  key={`link-${idx}`}
                  className="ledger-link"
                  x1={from.cx + 22}
                  y1={from.cy - 16}
                  x2={to.cx - 22}
                  y2={to.cy + 16}
                  stroke={idx === 3 ? "#F59E0B" : "#22C55E"}
                  strokeWidth={idx === 3 ? 2 : 1.6}
                  strokeDasharray="6 6"
                  strokeLinecap="round"
                  opacity={idx === 3 ? 0.9 : 0.65}
                />
              );
            })}
          </g>

          {/* 4 Confirmed Isometric Blocks */}
          {CONFIRMED_BLOCKS.map((blk, i) => {
            const { top, left, right } = cubePolygons(blk.cx, blk.cy);
            return (
              <g key={`blk-${i}`}>
                {/* Left Face */}
                <polygon
                  points={left}
                  fill="#0F2B20"
                  stroke="#22C55E"
                  strokeOpacity="0.35"
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                />
                {/* Right Face */}
                <polygon
                  points={right}
                  fill="#0A1E16"
                  stroke="#22C55E"
                  strokeOpacity="0.28"
                  strokeWidth="1.1"
                  strokeLinejoin="round"
                />
                {/* Top Face */}
                <polygon
                  points={top}
                  fill="#194232"
                  stroke="#22C55E"
                  strokeOpacity="0.55"
                  strokeWidth="1.25"
                  strokeLinejoin="round"
                />
                {/* Internal Circuit / Hash Vector Detail on Top Face */}
                <polyline
                  points={`${blk.cx - 14},${blk.cy} ${blk.cx - 4},${blk.cy - 5} ${blk.cx + 6},${blk.cy + 1} ${blk.cx + 15},${blk.cy - 4}`}
                  fill="none"
                  stroke="#22C55E"
                  strokeOpacity="0.55"
                  strokeWidth="1.1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                <circle
                  cx={blk.cx - 14}
                  cy={blk.cy}
                  r="1.6"
                  fill="#22C55E"
                  opacity="0.7"
                />
                <circle
                  cx={blk.cx + 15}
                  cy={blk.cy - 4}
                  r="1.6"
                  fill="#22C55E"
                  opacity="0.7"
                />
                {/* Side Hash Accent */}
                <line
                  x1={blk.cx - 22}
                  y1={blk.cy + 11}
                  x2={blk.cx - 9}
                  y2={blk.cy + 18}
                  stroke="#22C55E"
                  strokeOpacity="0.4"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                />
              </g>
            );
          })}
        </g>

        {/* Traveling Gold Data Packets Along Ledger Spine */}
        <g pointerEvents="none">
          {[0, 1, 2, 3].map((pIdx) => (
            <g
              key={`pkt-${pIdx}`}
              className="data-packet"
              style={{ opacity: 0, transformOrigin: "0px 0px" }}
            >
              <circle r="4.5" fill="#F59E0B" opacity="0.35" />
              <circle r="2.4" fill="#FBBF24" />
            </g>
          ))}
        </g>

        {/* Share Accepted Gold Ripple Ring Around Active Tip Block */}
        <polygon
          className="tip-pulse-ring"
          points={tipGeom.top}
          fill="none"
          stroke="#FBBF24"
          strokeWidth="2"
          strokeLinejoin="round"
          style={{
            opacity: 0,
            transformOrigin: `${TIP_BLOCK.cx}px ${TIP_BLOCK.cy}px`,
          }}
        />

        {/* Active Top Tip Block with Gold Wireframe & SealNet Geometric Emblem */}
        <g
          className="tip-block-group"
          style={{
            transformOrigin: `${TIP_BLOCK.cx}px ${TIP_BLOCK.cy}px`,
          }}
        >
          <g className="tip-breathe-target">
          {/* Left Face */}
          <polygon
            points={tipGeom.left}
            fill="#142C21"
            stroke="#F59E0B"
            strokeOpacity="0.75"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          {/* Right Face */}
          <polygon
            points={tipGeom.right}
            fill="#0D1F17"
            stroke="#F59E0B"
            strokeOpacity="0.6"
            strokeWidth="1.4"
            strokeLinejoin="round"
          />
          {/* Top Face */}
          <polygon
            className="tip-wireframe"
            points={tipGeom.top}
            fill="#1D3E2E"
            stroke="#FBBF24"
            strokeWidth="1.8"
            strokeLinejoin="round"
          />

          {/* Isometric SealNet Geometric Emblem Inside Tip Top Face */}
          <g strokeLinejoin="round" strokeLinecap="round">
            <polygon
              points={`${TIP_BLOCK.cx},${TIP_BLOCK.cy - 10} ${TIP_BLOCK.cx + 18},${TIP_BLOCK.cy} ${TIP_BLOCK.cx},${TIP_BLOCK.cy + 10} ${TIP_BLOCK.cx - 18},${TIP_BLOCK.cy}`}
              fill="#F59E0B"
              fillOpacity="0.16"
              stroke="#FBBF24"
              strokeWidth="1.2"
            />
            <polygon
              points={`${TIP_BLOCK.cx},${TIP_BLOCK.cy - 5} ${TIP_BLOCK.cx + 9},${TIP_BLOCK.cy} ${TIP_BLOCK.cx},${TIP_BLOCK.cy + 5} ${TIP_BLOCK.cx - 9},${TIP_BLOCK.cy}`}
              fill="#FBBF24"
              fillOpacity="0.85"
            />
            <line
              x1={TIP_BLOCK.cx - 18}
              y1={TIP_BLOCK.cy + 11}
              x2={TIP_BLOCK.cx - 7}
              y2={TIP_BLOCK.cy + 17}
              stroke="#FBBF24"
              strokeWidth="1.4"
              opacity="0.8"
            />
            <line
              x1={TIP_BLOCK.cx + 8}
              y1={TIP_BLOCK.cy + 16}
              x2={TIP_BLOCK.cx + 21}
              y2={TIP_BLOCK.cy + 9}
              stroke="#F59E0B"
              strokeWidth="1.4"
              opacity="0.65"
            />
          </g>
          </g>
        </g>
      </svg>
    </div>
  );
});
