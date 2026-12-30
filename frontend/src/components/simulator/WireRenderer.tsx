/**
 * WireRenderer — purely visual renderer for a single wire.
 * All interaction (click/hover/drag) is handled by SimulatorCanvas.
 */

import React from 'react';
import type { Wire } from '../../types/wire';
import { generateOrthogonalPath, roundedPathFromPoints } from '../../utils/wireUtils';
import { cssVar } from '../../lib/theme';
import { wireEdge } from '../../utils/wireEdge';
import { looseWirePoints } from './looseWire';

interface WireRendererProps {
  wire: Wire;
  isSelected: boolean;
  isHovered: boolean;
  /** Temporary waypoints used during drag preview */
  previewWaypoints?: { x: number; y: number }[];
  /** Override the full SVG path string (used during segment drag preview) */
  overridePath?: string;
  /** Dashes that leave a gap where another wire passes over (utils/wireCrossings.ts). */
  gaps?: string;
  /** Off its pin: dashed, and its end left short of the pin it belongs to. */
  loose?: boolean;
}

export const WireRenderer: React.FC<WireRendererProps> = ({
  wire,
  isSelected,
  isHovered,
  previewWaypoints,
  overridePath,
  gaps,
  loose = false,
}) => {
  // Breadboard seating wires are pure connectivity — the part visually
  // sits in the holes, so there is nothing to draw.
  if (wire.bb) return null;

  const waypoints = previewWaypoints ?? wire.waypoints;
  const loosePoints = loose ? looseWirePoints({ ...wire, waypoints }) : null;
  const path =
    overridePath ??
    (loosePoints
      ? roundedPathFromPoints(loosePoints)
      : generateOrthogonalPath(wire.start, waypoints, wire.end));

  if (!path) return null;

  const color = wire.color;
  // The wire's colour is the user's, and its border a darker shade of it
  // (utils/wireEdge.ts). It used to be the canvas's own colour: a black wire
  // was lost on the dark canvas, and on the light one every wire wore white.
  // The hover wash and the selection dashes are canvas chrome, per theme.
  const edge = wireEdge(color, cssVar('--color-canvas-bg'), cssVar('--color-wire-outline'));
  const marker = cssVar('--color-wire-marker');
  const strokeW = isSelected ? 4 : 3;
  const edgeW = isSelected ? 6.5 : 5;
  // Under another wire the line stops short: they cross, they do not join.
  const cut = loose
    ? { strokeDasharray: '7 6' }
    : gaps
      ? ({ strokeDasharray: gaps, strokeLinecap: 'butt' } as const)
      : undefined;
  const freeEnd = loosePoints?.[loosePoints.length - 1];

  return (
    <g
      data-wire-id={wire.id}
      style={{ pointerEvents: 'none' }}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {/* Hover highlight, a glow around the wire */}
      {isHovered && !isSelected && (
        <path d={path} stroke={marker} strokeWidth="9" fill="none" opacity="0.25" />
      )}

      {/* Border: body, and one wire told from another where they cross */}
      <path d={path} stroke={edge} strokeWidth={edgeW} fill="none" {...cut} />

      {/* Visible wire */}
      <path d={path} stroke={color} strokeWidth={strokeW} fill="none" {...cut} />

      {/* Selection dashed highlight */}
      {isSelected && (
        <path
          d={path}
          stroke={marker}
          strokeWidth="1.5"
          fill="none"
          strokeDasharray="6,4"
          opacity="0.6"
        />
      )}

      {/* Endpoint dots */}
      <circle
        cx={wire.start.x}
        cy={wire.start.y}
        r="3.5"
        fill={color}
        stroke={edge}
        strokeWidth="1"
      />
      {freeEnd ? (
        <>
          {/* The bare copper of the free end, and the pin it came off */}
          <circle
            cx={freeEnd.x}
            cy={freeEnd.y}
            r="4.5"
            fill="#d08a3c"
            stroke="#1a1a1a"
            strokeWidth="1.2"
          />
          <circle
            cx={wire.end.x}
            cy={wire.end.y}
            r="7"
            fill="none"
            stroke={cssVar('--color-feedback-warning')}
            strokeWidth="2"
            strokeDasharray="3 2.5"
          />
        </>
      ) : (
        <circle cx={wire.end.x} cy={wire.end.y} r="3.5" fill={color} stroke={edge} strokeWidth="1" />
      )}
    </g>
  );
};
