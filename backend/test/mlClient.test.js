import test from "node:test";
import assert from "node:assert/strict";
import { predictAdvisory } from "../src/services/mlClient.js";

test("ML advisory accepts only a valid gross-depth prediction in millimetres", async () => {
  const originalFetch = globalThis.fetch;
  const oldUrl = process.env.ML_API_URL;
  process.env.ML_API_URL = "http://ml.test";
  const field = { crop: "wheat", soilType: "clay_loam", growthStage: "initial", irrigationMethod: "drip" };
  const reading = { soilMoisture: 23 };

  try {
    for (const response of [
      { predictedGrossMm: 20, unit: "litres" },
      { predictedGrossMm: null, unit: "mm" },
      { predictedGrossMm: -1, unit: "mm" }
    ]) {
      globalThis.fetch = async () => new Response(JSON.stringify(response), { status: 200 });
      const result = await predictAdvisory(field, reading, { available: false });
      assert.equal(result.available, false);
    }

    globalThis.fetch = async () => new Response(JSON.stringify({
      predictedGrossMm: 20,
      unit: "mm",
      modelVersion: "existing-model"
    }), { status: 200 });
    const valid = await predictAdvisory(field, reading, { available: false });
    assert.equal(valid.available, true);
    assert.equal(valid.unit, "mm");
    assert.equal(valid.predictedGrossMm, 20);
    assert.equal(valid.modelVersion, "existing-model");
  } finally {
    globalThis.fetch = originalFetch;
    if (oldUrl === undefined) delete process.env.ML_API_URL;
    else process.env.ML_API_URL = oldUrl;
  }
});
