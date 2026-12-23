import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchGuideCorpus } from "./api";
import { fromGuide } from "./corpus";

const FIRST = {
  slug: "room-agent",
  audience: "agent",
  title: "The room agent",
  summary: "How it works",
  version: 3,
  body: "first",
  pages: [{ slug: "room-agent-answering", title: "Answering" }],
};
const PAGE = { slug: "room-agent-answering", audience: "agent", title: "Answering", summary: "", version: 3, body: "how to answer" };

function serve(answers: Record<string, unknown>) {
  vi.stubGlobal("fetch", (url: string) => {
    const body = answers[new URL(url, "http://core").pathname];
    return Promise.resolve(new Response(JSON.stringify(body ?? {}), { status: body ? 200 : 404 }));
  });
}

afterEach(() => vi.unstubAllGlobals());

describe("the public corpus holds each guide with its later pages (ISS-2026)", () => {
  it("lists a page after the guide it belongs to, at an address of its own", async () => {
    serve({
      "/api/guides": { guides: [FIRST] },
      "/api/guides/room-agent": { guide: FIRST },
      "/api/guides/room-agent-answering": { guide: PAGE },
    });
    const corpus = (await fetchGuideCorpus()).map(fromGuide);
    expect(corpus.map((d) => d.href)).toEqual(["/guides/room-agent", "/guides/room-agent-answering"]);
    expect(corpus[1]).toMatchObject({ body: "how to answer", summary: "A page of The room agent" });
  });

  it("refuses by name a page its guide lists and core does not serve", async () => {
    serve({ "/api/guides": { guides: [FIRST] }, "/api/guides/room-agent": { guide: FIRST } });
    await expect(fetchGuideCorpus()).rejects.toThrow("room-agent-answering");
  });
});
