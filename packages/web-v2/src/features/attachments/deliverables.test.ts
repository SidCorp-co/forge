import { describe, expect, it } from "vitest";
import { type DeliverableRow, galleryOf, kindOf, optionOf, plainName, sideFromShape, sideOf, viewerFiles } from "./deliverables";

const row = (name: string, createdAt = "2026-12-04T05:00:00Z", mime = "image/png"): DeliverableRow => ({ id: name, name, mime, size: 1, url: `/api/${name}`, createdAt });

describe("what a file is", () => {
  it("reads an html stored as text/plain by its extension, and a pdf by its type", () => {
    expect(kindOf({ name: "a.html", mime: "text/plain" })).toBe("page");
    expect(kindOf({ name: "a.HTM", mime: "text/html" })).toBe("page");
    expect(kindOf({ name: "a.pdf", mime: "application/pdf" })).toBe("pdf");
    expect(kindOf({ name: "a.csv", mime: "text/csv" })).toBe("other");
  });

  it("names an option and a side from the file name, never from a word that only starts like one", () => {
    expect(optionOf("option-a-mobile.png")).toBe("A");
    expect(optionOf("optionB_desktop.png")).toBe("B");
    expect(optionOf("hphome-ui-options-mobile.html")).toBeNull();
    expect(sideOf("hphome-ui-options-mobile.html")).toBe("mobile");
    expect(sideOf("frame-login.png")).toBeNull();
  });

  it("calls a phone sheet Mobile, not Desktop, by its name or its shape (ISS-1569 b)", () => {
    expect(sideOf("hrm-iphone-comparison.png")).toBe("mobile");
    expect(sideOf("rooms-ipad.png")).toBe("tablet");
    expect(sideFromShape(null, 390, 844)).toBe("mobile");
    expect(sideFromShape(null, 1440, 900)).toBe("desktop");
    // the name's group wins over the shape (ISS-351: mobile-option-A is 2168x958, desktop-option-A 1408x3913)
    expect(sideFromShape(sideOf("mobile-option-A.png"), 2168, 958)).toBe("mobile");
    expect(sideFromShape(sideOf("desktop-option-A.png"), 1408, 3913)).toBe("desktop");
    expect(sideFromShape("desktop", 390, 844)).toBe("desktop");
    expect(sideFromShape("tablet", 820, 1180)).toBe("tablet");
    expect(sideFromShape("mobile", 0, 0)).toBe("mobile");
  });
});

describe("a readable name", () => {
  it("drops the extension, a hash, a long number and the group word, and keeps three words", () => {
    expect(plainName("login-screen-3fa9c2d1e7.png")).toBe("login screen");
    expect(plainName("figcraft_frame_rooms_mobile_20261204.png")).toBe("figcraft frame rooms");
    expect(plainName("qa-witness-evidence-screenshot-1.png")).toBe("qa witness evidence");
  });
});

describe("the gallery", () => {
  const old = "2026-12-02T05:00:00Z";
  const files = [
    ...["a", "b"].map((l) => row(`option-${l}-desktop.png`)),
    ...["b", "a"].map((l) => row(`option-${l}-mobile.png`)),
    row("figcraft-frame-login.png", old),
    row("option-a-mobile-old.png", old),
  ];

  it("groups by side, newest group first, options in letter order", () => {
    const g = galleryOf(files);
    expect(g.grouped).toBe(true);
    expect(g.groups.map((x) => x.side)).toEqual(["mobile", "desktop"]);
    expect(g.groups[0]?.items.map((i) => i.option)).toEqual(["A", "B"]);
  });

  it("folds what a newer file replaced and what names nothing, newest first", () => {
    const g = galleryOf(files);
    expect(g.earlier.map((i) => i.row.name).sort()).toEqual(["figcraft-frame-login.png", "option-a-mobile-old.png"]);
  });

  it("puts a group with a newer file before an older one whatever its side", () => {
    const g = galleryOf([row("option-a-mobile.png", "2026-12-01T00:00:00Z"), row("option-a-desktop.png", "2026-12-03T00:00:00Z")]);
    expect(g.groups.map((x) => x.side)).toEqual(["desktop", "mobile"]);
  });

  it("leads with a newer picture that names nothing, over older placed ones (ISS-1569 a)", () => {
    const g = galleryOf([row("01-sign-in-desktop.png", "2026-12-01T00:00:00Z"), row("03-rooms-desktop.png", "2026-12-01T00:00:00Z"), row("hrm-new-sheet.png", "2026-12-04T00:00:00Z"), row("hrm-new-sheet.png-copy.png", "2026-12-01T00:00:00Z")]);
    expect(g.groups[0]?.side).toBeNull();
    expect(g.groups[0]?.items.map((i) => i.row.name)).toEqual(["hrm-new-sheet.png"]);
    expect(g.earlier.map((i) => i.row.name)).toEqual(["hrm-new-sheet.png-copy.png"]);
  });

  it("shows pictures that name nothing as one open gallery, none folded", () => {
    const g = galleryOf([row("frame-1.png", "2026-12-01T00:00:00Z"), row("frame-2.png", "2026-12-02T00:00:00Z")]);
    expect(g.grouped).toBe(false);
    expect(g.earlier).toEqual([]);
    expect(g.groups[0]?.items.map((i) => i.row.name)).toEqual(["frame-2.png", "frame-1.png"]);
  });
});

describe("the viewer's files", () => {
  it("lists pages before a pdf made at the same moment, mobile before desktop", () => {
    const names = viewerFiles([row("x.pdf", undefined, "application/pdf"), row("p-desktop.html", undefined, "text/plain"), row("p-mobile.html", undefined, "text/plain"), row("a.png")]).map((r) => r.name);
    expect(names).toEqual(["p-mobile.html", "p-desktop.html", "x.pdf"]);
  });
});

describe("earlier work in a group (ISS-2096 c20)", () => {
  const dec = "2026-12-01T03:00:00Z";
  const later = "2026-12-04T05:00:00Z";

  it("marks frames from before the options, and puts them after the options", () => {
    const g = galleryOf([row("frame-login-desktop.png", dec), row("option-b-desktop.png", later), row("option-a-desktop.png", later), row("sketch-desktop.png", later)]);
    expect(g.groups[0]?.items.map((i) => [i.row.name, i.before === true])).toEqual([
      ["option-a-desktop.png", false],
      ["option-b-desktop.png", false],
      ["sketch-desktop.png", false],
      ["frame-login-desktop.png", true],
    ]);
  });

  it("marks the older round of pictures that name nothing, and never an option", () => {
    const plain = galleryOf([row("frame-1.png", dec), row("frame-2.png", later)]);
    expect(plain.groups[0]?.items.map((i) => i.before === true)).toEqual([false, true]);
    const options = galleryOf([row("option-a-mobile.png", dec), row("option-b-mobile.png", later)]);
    expect(options.groups[0]?.items.map((i) => i.before === true)).toEqual([false, false]);
  });
});

describe("a round is read across every group (ISS-2096 c20, ISS-1569's files)", () => {
  const files = [
    row("a-mobile-1440.png", "2026-12-04T14:25:52.152Z"),
    row("a-mobile-400.png", "2026-12-04T14:25:53.405Z"),
    row("htmlview-1440.png", "2026-12-04T14:25:53.849Z"),
    row("lightbox-400.png", "2026-12-04T14:25:54.389Z"),
    row("iss351-1440-fold.png", "2026-12-04T14:25:54.840Z"),
    row("iss351-400-fold.png", "2026-12-04T14:25:55.458Z"),
    row("iss351-dev932-1440.png", "2026-12-05T00:52:39.213Z"),
    row("iss351-dev932-400.png", "2026-12-05T00:52:39.693Z"),
    row("iss351-dev933-1440.png", "2026-12-05T01:44:43.952Z"),
    row("iss351-dev933-400.png", "2026-12-05T01:44:44.360Z"),
    row("iss351-dev933-open.png", "2026-12-05T01:44:44.831Z"),
    row("iss351-dev962-1440.png", "2026-12-06T23:47:23.185Z"),
    row("iss351-dev962-400.png", "2026-12-06T23:47:24.174Z"),
    row("iss351-dev962-400-stuck.png", "2026-12-06T23:47:24.841Z"),
  ];
  const shown = (g: ReturnType<typeof galleryOf>) => g.groups.flatMap((x) => x.items);

  it("marks a group made only of older pictures as earlier, since a newer round stands in another group", () => {
    const mobile = galleryOf(files).groups.find((x) => x.side === "mobile");
    expect(mobile?.items.map((i) => [i.row.name, i.before === true])).toEqual([
      ["a-mobile-400.png", true],
      ["a-mobile-1440.png", true],
    ]);
  });

  it("leaves every picture of the newest round current, never folded for sharing its first three words", () => {
    const g = galleryOf(files);
    const current = shown(g).filter((i) => !i.before).map((i) => i.row.name).sort();
    expect(current).toEqual(["iss351-dev962-1440.png", "iss351-dev962-400-stuck.png", "iss351-dev962-400.png"]);
    expect(g.earlier.map((i) => i.row.name)).not.toContain("iss351-dev962-400-stuck.png");
    expect(shown(g)[0]?.before).not.toBe(true);
  });
});
