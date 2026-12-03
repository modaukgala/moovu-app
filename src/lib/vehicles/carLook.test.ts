import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types tests require an explicit extension.
import { carLook } from "./carLook.ts";

test("cleans up how drivers typed their car", () => {
  assert.deepEqual(carLook({ make: "VW", model: "Polo sadan", color: "White" }).name, "Volkswagen Polo Sedan");
  assert.equal(carLook({ make: "Suzuki ", model: "Ertiga", color: "Meroon" }).shape, "mpv");
  assert.equal(carLook({ make: "Suzuki ", model: "Ertiga", color: "Meroon" }).colour, "Maroon");
  assert.equal(carLook({ make: "Polo", model: "Bujwa", color: "Silver" }).name, "Volkswagen Polo");
  assert.equal(carLook({ make: "Toyota tazz", model: "2005", color: "Sky blue" }).name, "Toyota Tazz");
  assert.equal(carLook({ make: "KUV", model: "Mahindra", color: "Orange " }).shape, "suv");
  assert.equal(carLook({ make: "Ford ", model: "Fiesta", color: "Silver" }).paint, "#c0c6cf");
  assert.equal(carLook({ make: "Volkswagen", model: "Vw", color: "Dark silver" }).name, "Volkswagen");
  assert.equal(carLook({ make: "Unknownmake", model: "X1", color: "" }).shape, "sedan");
});

test("one picture per model and colour family", () => {
  assert.equal(carLook({ make: "Suzuki", model: "Ertika", color: "Pearl white" }).slug, "suzuki-ertiga-white");
  assert.equal(carLook({ make: "ertiga", model: "Suzuki", color: "White" }).slug, "suzuki-ertiga-white");
  assert.equal(carLook({ make: "Suzuki", model: "Ertiga", color: "Silver Gray" }).slug, "suzuki-ertiga-silver");
  assert.equal(carLook({ make: "Volkswagen", model: "Polo vivo", color: null }).slug, "volkswagen-polo-vivo-any");
});
