import { it, expect } from 'vitest';
import * as THREE from 'three';
import { registerScan } from '../src/carpet/carpetMesh.js';
import { renderRatio, QUALITY } from '../src/scene/renderPipeline.js';

it.each(['06','07','09'])('keeps %s borders, fold and hit coordinates intact', id => {
  const geometry = new THREE.PlaneGeometry(1, 1, 40, 40);
  const original = geometry.attributes.uv.array.slice();
  const map = new THREE.Texture();
  registerScan(geometry, map, id);
  expect(map.channel).toBe(1);
  expect(geometry.attributes.uv.array).toEqual(original);
  const uv = geometry.attributes.uv1;
  expect(uv.array).not.toEqual(original);
  for (let i = 0; i < uv.count; i++) {
    const x = uv.getX(i), y = uv.getY(i);
    if (i % 41 === 0 || i % 41 === 40) expect(x).toBe(original[i*2]);
    if (i < 41 || i >= uv.count-41) expect(y).toBe(original[i*2+1]);
    if (i % 41) expect(x).toBeGreaterThan(uv.getX(i-1));
    if (i >= 41) expect(y).toBeLessThan(uv.getY(i-41));
  }
});

it.each(Object.keys(QUALITY))('limits desktop render area for %s', level => {
  for (const [w,h,dpr] of [[3840,2160,1],[1920,1080,2],[1280,720,1]]) {
    const ratio = renderRatio(level,w,h,dpr);
    expect(ratio).toBeLessThanOrEqual(dpr);
    expect(Math.floor(w*ratio)*Math.floor(h*ratio)).toBeLessThanOrEqual(QUALITY[level].pixels);
  }
});
