// src/hooks/useMattePaperGrain.ts
import { useEffect, useState } from 'react';

export function useMattePaperGrain(): string {
  const [grainUrl, setGrainUrl] = useState<string>('');

  useEffect(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const imgData = ctx.createImageData(96, 96);
    const data = imgData.data;
    for (let i = 0; i < data.length; i += 4) {
      const val = Math.floor(Math.random() * 255);
      data[i] = val;
      data[i + 1] = Math.floor(val * 0.92);
      data[i + 2] = Math.floor(val * 0.82);
      data[i + 3] = 11; // ~4.3% subtle matte opacity
    }
    ctx.putImageData(imgData, 0, 0);
    setGrainUrl(canvas.toDataURL('image/png'));
  }, []);

  return grainUrl;
}
