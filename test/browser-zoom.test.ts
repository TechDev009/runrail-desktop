import { expect, test } from "bun:test"
import { stepZoom } from "../src/app/previews"

test("page zoom steps through its levels and stops at the ends", () => {
  expect(stepZoom(1, 1)).toBe(1.1)
  expect(stepZoom(1, -1)).toBe(0.9)
  expect(stepZoom(2, 1)).toBe(2)
  expect(stepZoom(0.5, -1)).toBe(0.5)
})
