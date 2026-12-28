import { expect, test } from "bun:test"
import { bindings, bindingNames, presets, setIdeKeymap, useIdeKeymap } from "../src/app/ideKeymap"

test("IDE presets have distinct bindings for every listed action on Mac and PC", () => {
  for (const { value } of presets) {
    for (const mac of [true, false]) {
      const keys = bindings(value, mac)
      expect(Object.keys(keys).sort()).toEqual(Object.keys(bindingNames).sort())
      const shortcuts = Object.values(keys).map((key) => mac ? key : key.replace("mod+", "ctrl+"))
      expect(new Set(shortcuts).size).toBe(shortcuts.length)
    }
  }
})

test("IDE keymaps switch the same accelerator between editing actions", () => {
  const original = useIdeKeymap.getState().preset
  try {
    for (const [preset, action] of [["vscode", "next"], ["intellij", "duplicate"], ["eclipse", "delete"]] as const) {
      setIdeKeymap(preset)
      expect(bindings(useIdeKeymap.getState().preset)[action]).toBe("mod+d")
    }
    expect(bindings("intellij", true).files).toBe("mod+shift+o")
    expect(bindings("intellij", false).files).toBe("mod+shift+n")
    expect(bindings("eclipse").format).toBe("mod+shift+f")
    expect(bindings("vscode").rename).toBe("f2")
  } finally {
    setIdeKeymap(original)
  }
})
