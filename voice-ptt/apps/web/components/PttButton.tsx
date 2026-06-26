'use client';

import { useCallback, useEffect, useRef } from 'react';

interface Props {
  disabled?: boolean;
  recording: boolean;
  onStart: () => void;
  onStop: () => void;
}

/**
 * Big hold-to-talk button. Works with pointer (mouse + touch) and the spacebar.
 * Press = start, release = stop. Releasing outside the button still stops.
 */
export function PttButton({ disabled, recording, onStart, onStop }: Props) {
  const heldRef = useRef(false);

  const start = useCallback(() => {
    if (disabled || heldRef.current) return;
    heldRef.current = true;
    onStart();
  }, [disabled, onStart]);

  const stop = useCallback(() => {
    if (!heldRef.current) return;
    heldRef.current = false;
    onStop();
  }, [onStop]);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        start();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        e.preventDefault();
        stop();
      }
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
    };
  }, [start, stop]);

  return (
    <button
      type="button"
      className={`ptt${recording ? ' active' : ''}`}
      disabled={disabled}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        start();
      }}
      onPointerUp={stop}
      onPointerCancel={stop}
      onLostPointerCapture={stop}
    >
      {recording ? 'RELEASE TO SEND' : 'HOLD TO TALK'}
    </button>
  );
}
