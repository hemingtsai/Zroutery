import { describe, expect, it } from "vitest";
import { namespace } from "./namespace";

describe("locale namespaces", () => {
  it("retains full keys, entry order and literal values when sections are spread", () => {
    const entries = { title: "Title", "nested.name": "{n} item | {n} items" } as const;
    const expanded = namespace("section", entries);
    // These assignments also check that the helper preserves literal key/value types.
    const title: "Title" = expanded["section.title"];
    const plural: "{n} item | {n} items" = expanded["section.nested.name"];
    const dictionary = { first: "First", ...expanded, last: "Last" };
    expect(Object.entries(dictionary)).toEqual([
      ["first", "First"], ["section.title", title],
      ["section.nested.name", plural], ["last", "Last"],
    ]);
    expect(entries).toEqual({ title: "Title", "nested.name": "{n} item | {n} items" });
  });

  it("produces ordinary dictionary properties, including unusual suffixes", () => {
    const expanded = namespace("section", { "": "", "0": "zero", constructor: "constructor" });
    expect(Object.getPrototypeOf(expanded)).toBe(Object.prototype);
    expect(Object.getOwnPropertyDescriptor(expanded, "section.constructor")).toEqual({
      value: "constructor", writable: true, enumerable: true, configurable: true,
    });
    expect(expanded).toEqual({ "section.0": "zero", "section.": "", "section.constructor": "constructor" });
    expect(namespace("empty", {})).toEqual({});
  });
});
