// One place that knows which engine goes with which style.
import { Field } from './field.js';
import { SandPlate } from './sand.js';

export function makeEngine(style) {
  return style === 'sand' ? new SandPlate() : new Field();
}
