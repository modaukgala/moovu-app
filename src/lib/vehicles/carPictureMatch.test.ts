import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error Node strip-types tests require an explicit extension.
import { choosePicture, parsePictureName } from "./carPictureMatch.ts";

const files = ["suzuki-ertiga-white--2015.jpg", "suzuki-ertiga-white--2023.jpg", "toyota-rumion-white--2025.jpg",
  "toyota-rumion-silver--2023.jpg", "toyota-yaris-white--2008.jpg", "toyota-yaris-white--2018.jpg", "volkswagen-polo-white--2022.jpg",
  "volkswagen-polo-grey--2021.jpg", "volkswagen-polo-vivo-any--2013.jpg"].map((n) => parsePictureName(n)!);
const pick = (slug: string, year: number | null) => choosePicture(files, slug, year)?.file ?? null;

test("closest year of the same car and colour", () => {
  assert.equal(pick("suzuki-ertiga-white", 2016), "suzuki-ertiga-white--2015.jpg");
  assert.equal(pick("suzuki-ertiga-white", 2026), "suzuki-ertiga-white--2023.jpg");
  assert.equal(pick("toyota-rumion-white", 2026), "toyota-rumion-white--2025.jpg");
});
test("stand-ins: near colour and close model", () => {
  assert.equal(pick("toyota-rumion-grey", 2020), "toyota-rumion-silver--2023.jpg");
  assert.equal(pick("toyota-vitz-white", 2026), "toyota-yaris-white--2018.jpg");
  assert.equal(pick("volkswagen-polo-sedan-white", 2026), "volkswagen-polo-white--2022.jpg");
  assert.equal(pick("volkswagen-silver", 2020), "volkswagen-polo-grey--2021.jpg");
  assert.equal(pick("mazda-black", 2008), null);
});
