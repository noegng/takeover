import { readFileSync } from 'node:fs';
import { shopProject } from './shop.mjs';

export function fakeShopProject() {
  return shopProject(readFileSync(new URL('../fixtures/shop-demo.csv', import.meta.url), 'utf8'));
}
