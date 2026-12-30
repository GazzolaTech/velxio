/**
 * The small menu that a click on something of the canvas opens (a wire, a
 * battery): where the click was, moved in when the window ends before it does.
 */
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useIsCoarsePointer } from '../../utils/useTouchDevice';

/** Least room between the menu and the edge of the window. */
const MARGIN = 8;

export const CanvasMenu: React.FC<{
  /** Where the click was, in the window. */
  x: number;
  y: number;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ x, y, onClose, children }) => {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: x, top: y });

  // After every render: what the menu offers can change while it is open.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const left = Math.max(MARGIN, Math.min(x, window.innerWidth - menu.offsetWidth - MARGIN));
    const top = Math.max(MARGIN, Math.min(y, window.innerHeight - menu.offsetHeight - MARGIN));
    setAt((was) => (was.left === left && was.top === top ? was : { left, top }));
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <>
      <div
        style={{ position: 'fixed', inset: 0, zIndex: 9998 }}
        onClick={onClose}
        onContextMenu={(e) => {
          e.preventDefault();
          onClose();
        }}
      />
      <div
        ref={ref}
        style={{
          position: 'fixed',
          ...at,
          background: 'var(--wb-3)',
          border: '1px solid var(--wb-7)',
          borderRadius: 6,
          padding: 8,
          zIndex: 9999,
          width: 'max-content',
          minWidth: 188,
          maxWidth: 240,
          boxShadow: '0 4px 16px rgba(0,0,0,0.4)',
          fontSize: 13,
        }}
      >
        {children}
      </div>
    </>
  );
};

export const CanvasMenuItem: React.FC<{
  onClick: () => void;
  /** The paths of a 24 x 24 line icon. */
  icon: React.ReactNode;
  children: React.ReactNode;
}> = ({ onClick, icon, children }) => {
  const coarse = useIsCoarsePointer();
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        width: '100%',
        minHeight: coarse ? 44 : undefined,
        padding: '7px 6px',
        background: 'none',
        border: 'none',
        color: 'var(--wb-13)',
        cursor: 'pointer',
        fontSize: 13,
        textAlign: 'left',
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.background = 'var(--wb-4)';
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.background = 'none';
      }}
    >
      <svg
        width="15"
        height="15"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        style={{ flexShrink: 0 }}
      >
        {icon}
      </svg>
      {children}
    </button>
  );
};
