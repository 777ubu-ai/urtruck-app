import { useEffect, useState } from 'react';

// Один таймер на экран ленты, без запросов и отдельных таймеров карточек.
export function useListingClock() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
