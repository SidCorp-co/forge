import { fireEvent, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { renderWithQuery } from "@/test/render";
import { Deliverables } from "./deliverables";

const row = (name: string, createdAt: string, mime = "image/png") => ({ id: name, name, mime, size: 10, url: `/api/a/${name}`, createdAt });
const NEW = "2026-12-04T05:00:00Z";
const OLD = "2026-12-02T05:00:00Z";

describe("what an item delivers, on the page", () => {
  it("labels each picture by option and group, and folds the older ones", () => {
    renderWithQuery(<Deliverables rows={[row("option-a-mobile.png", NEW), row("option-b-mobile.png", NEW), row("option-a-desktop.png", NEW), row("frame-login.png", OLD)]} />);
    const mobile = screen.getByTestId("files-group-mobile");
    expect(within(mobile).getByText("Option A · Mobile")).toBeInTheDocument();
    expect(within(screen.getByTestId("files-group-desktop")).getByText("Option A · Desktop")).toBeInTheDocument();
    expect(within(screen.getByTestId("files-earlier")).getByText("Earlier")).toBeInTheDocument();
  });

  it("captions every picture: a readable name with no extension or hash where its name says no option", () => {
    renderWithQuery(<Deliverables rows={[row("login-screen-3fa9c2d1e7.png", NEW), row("a1b2c3d4e5f6.png", NEW)]} />);
    expect(screen.getByText("login screen")).toBeInTheDocument();
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(screen.getByText("Picture")).toBeInTheDocument();
  });

  it("fetches each tile lazily, and a picture naming no group takes its group from its shape once it loads (ISS-1569 b, c)", () => {
    renderWithQuery(<Deliverables rows={[row("rooms.png", NEW)]} />);
    const img = screen.getByRole("img");
    expect(img).toHaveAttribute("loading", "lazy");
    expect(img).toHaveAttribute("decoding", "async");
    expect(screen.queryByText(/· (Mobile|Desktop)/)).toBeNull();
    Object.defineProperty(img, "naturalWidth", { value: 390 });
    Object.defineProperty(img, "naturalHeight", { value: 844 });
    fireEvent.load(img);
    expect(screen.getAllByText("rooms · Mobile").length).toBeGreaterThan(0);
  });

  it("keeps the group the file name gives when the picture's shape says the other (ISS-351 option sheets)", () => {
    renderWithQuery(<Deliverables rows={[row("mobile-option-A.png", NEW), row("desktop-option-A.png", NEW)]} />);
    const [phone, desk] = screen.getAllByRole("img");
    // a phone sheet is a wide strip of screens, a desktop sheet a tall stack
    Object.defineProperty(phone, "naturalWidth", { value: 2168 });
    Object.defineProperty(phone, "naturalHeight", { value: 958 });
    Object.defineProperty(desk, "naturalWidth", { value: 1408 });
    Object.defineProperty(desk, "naturalHeight", { value: 3913 });
    fireEvent.load(phone);
    fireEvent.load(desk);
    expect(within(screen.getByTestId("files-group-mobile")).getByText("Option A · Mobile")).toBeInTheDocument();
    expect(within(screen.getByTestId("files-group-desktop")).getByText("Option A · Desktop")).toBeInTheDocument();
    expect(screen.queryByText("Option A · Desktop", { selector: "[data-testid=files-group-mobile] *" })).toBeNull();
  });

  it("labels every option picture A to E with the option and group its file name gives, whatever its shape (ISS-1598, L-268)", () => {
    const letters = ["A", "B", "C", "D", "E"];
    const names = letters.flatMap((l) => [`mobile-option-${l}.png`, `desktop-option-${l}.png`]);
    renderWithQuery(<Deliverables rows={names.map((n) => row(n, NEW))} />);
    // the gallery orders by group, so each tile is found by its file name
    const imgs = names.map((n) => within(screen.getByTitle(n)).getByRole("img"));
    // the real ISS-351 sheets: a phone sheet is wide, a desktop sheet is tall
    imgs.forEach((img, i) => {
      const phone = names[i]?.startsWith("mobile") ?? false;
      Object.defineProperty(img, "naturalWidth", { value: phone ? 2168 : 1408 });
      Object.defineProperty(img, "naturalHeight", { value: phone ? 958 : 3913 });
      fireEvent.load(img);
    });
    names.forEach((n, i) => {
      const letter = /option-([A-E])/.exec(n)?.[1];
      const side = n.startsWith("mobile") ? "Mobile" : "Desktop";
      expect(imgs[i]).toHaveAttribute("alt", `Option ${letter} \u00b7 ${side}`);
    });
    letters.forEach((l) => {
      expect(within(screen.getByTestId("files-group-mobile")).getAllByText(`Option ${l} \u00b7 Mobile`).length).toBeGreaterThan(0);
      expect(within(screen.getByTestId("files-group-desktop")).getAllByText(`Option ${l} \u00b7 Desktop`).length).toBeGreaterThan(0);
    });
  });

  it("draws nothing for no files, and says so once for a read that failed", () => {
    const empty = renderWithQuery(<Deliverables rows={[]} />);
    expect(empty.container).toBeEmptyDOMElement();
    empty.unmount();
    renderWithQuery(<Deliverables rows={[]} failed />);
    expect(screen.getByTestId("issue-files")).toHaveTextContent("Couldn't load");
  });

  it("offers a viewer tab for each page and pdf (a pdf by its readable name), an html stored as text/plain among them", () => {
    renderWithQuery(<Deliverables rows={[row("p-mobile.html", NEW, "text/plain"), row("p-desktop.html", NEW, "text/plain"), row("doi-chieu-v7.pdf", NEW, "application/pdf")]} />);
    const viewer = screen.getByTestId("files-viewer");
    expect(within(viewer).getAllByRole("button").map((b) => b.textContent)).toEqual(["Mobile page", "Desktop page", "doi chieu v7"]);
  });
});
