/**
 * @fileoverview A meter provider that records counter increments, for tests asserting what a
 * call counted. The caller restores the global provider with `metrics.disable()`.
 * @module tests/helpers/meter
 */

import { type Attributes, type MeterProvider, metrics } from '@opentelemetry/api';

/** Install the recording provider; returns the increments it records, in order. */
export function installFakeMeter() {
  const adds: Array<{ metric: string; value: number; attributes?: Attributes | undefined }> = [];
  const provider: MeterProvider = {
    getMeter: () =>
      ({
        createCounter: (name: string) => ({
          add: (value: number, attributes?: Attributes) => {
            adds.push({ metric: name, value, attributes });
          },
        }),
      }) as ReturnType<MeterProvider['getMeter']>,
  };
  metrics.setGlobalMeterProvider(provider);
  return adds;
}
