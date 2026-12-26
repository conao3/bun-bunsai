import { expect, test } from "bun:test";
import es from "../../../apps/server/src/services/es.ts";
import s3control from "../../../apps/server/src/services/s3control.ts";
import type { ParsedRequest } from "../../../apps/server/src/core/types.ts";

for (const service of [es, s3control]) {
  test(`${service.name} has a handler and an unambiguous HTTP route for every operation`, async () => {
    const model = await service.model.resolve();
    expect(Object.keys(service.operations).sort()).toEqual(
      Object.keys(model.operations).sort(),
    );
    for (const [name, { http }] of Object.entries(model.operations)) {
      const path = http!.requestUri!.replace(/\{[^}]+\}/g, "example");
      expect(
        service.resolveOperation(
          { method: http!.method, path } as ParsedRequest,
          model,
        ),
      ).toBe(name);
    }
  });
}
