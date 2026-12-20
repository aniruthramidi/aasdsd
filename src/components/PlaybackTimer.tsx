import { useEffect } from 'react';
import { usePlayerStore } from '@/stores/usePlayerStore';

const TICK_MS = 500;

export function PlaybackTimer() {
  const isPlaying = usePlayerStore((state) => state.isPlaying);
  const tick = usePlayerStore((state) => state.tick);

  useEffect(() => {
    if (!isPlaying) return;
    const interval = setInterval(() => {
      tick(TICK_MS);
    }, TICK_MS);
    return () => clearInterval(interval);
  }, [isPlaying, tick]);

  return null;
}
