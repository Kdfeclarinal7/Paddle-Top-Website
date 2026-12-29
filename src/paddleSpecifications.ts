import type { PaddleSpecification } from './types/paddle';

export const specificationFields = [
  ['weight', 'Weight', '7.8–8.2 oz'],
  ['core', 'Core', 'Polymer honeycomb'],
  ['coreThickness', 'Core Thickness', '16 mm'],
  ['surface', 'Surface', 'Raw carbon fiber'],
  ['gripSize', 'Grip Length', '5.5 in'],
  ['shape', 'Paddle Shape', 'Elongated'],
  ['balancePoint', 'Balance', 'Head heavy'],
  ['playStyle', 'Play Style Focus', 'Power and control'],
] as const satisfies ReadonlyArray<readonly [keyof PaddleSpecification, string, string]>;

export function cleanSpecifications(input: Partial<PaddleSpecification> = {}): PaddleSpecification {
  const result: PaddleSpecification = {
    weight: '', core: '', coreThickness: '', surface: '', gripSize: '', shape: '', balancePoint: '', playStyle: '',
  };
  for (const [key] of specificationFields) {
    result[key] = input[key]?.trim() ?? '';
  }
  return result;
}

export function visibleSpecifications(input: PaddleSpecification, compact = false) {
  return specificationFields.flatMap(([key, label]) => {
    if (compact && key !== 'core' && key !== 'weight') return [];
    const value = input[key]?.trim();
    return value ? [{ key, label, value }] : [];
  });
}
