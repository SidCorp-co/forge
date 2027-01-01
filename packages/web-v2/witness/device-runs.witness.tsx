// ISS-2396 c1, c6: a device's detail lists each open run with its checkout counts and age, no raw id; a run over a room request links to its channel.

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { OPEN_RUNS, SCREENS } from "@/test/vi-chrome-runners";
import "./entry";
import { InRouter } from "./router";

window.fetch = () => new Promise<Response>(() => {});

const replace = window.history.replaceState.bind(window.history);
window.history.replaceState = (state, unused, url) => {
  try {
    replace(state, unused, url);
  } catch {
  }
};

const detail = SCREENS.find((s) => s.name === "Runners · device detail");
if (!detail) throw new Error("no Runners device detail screen in the fixture");
const rows = () => [...document.querySelectorAll<HTMLElement>("[data-testid=open-run]")];
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function probe(): string[] {
  const out: string[] = [];
  const drawn = rows();
  if (drawn.length !== OPEN_RUNS.length) out.push(`${drawn.length} open run(s) drawn of ${OPEN_RUNS.length}`);
  const [working, quiet] = drawn.map((r) => r.innerText.replace(/\s+/g, " ").trim());
  if (!working?.includes("2 unpushed · 5 changed")) out.push(`the working run shows no progress: "${working}"`);
  if (!/Active 3m ago/.test(working ?? "")) out.push(`the working run shows no age: "${working}"`);
  if (!quiet?.includes("Progress unread") || !/Active 1h/.test(quiet)) out.push(`the quiet run reads "${quiet}"`);
  const request = document.querySelector<HTMLAnchorElement>("[data-testid=open-run-request]");
  if (!request) out.push("the run over a room request has no link to it");
  else if (request.textContent?.trim() !== "Catalog shot mockups" || !request.href.endsWith("/projects/hop/channels/room-3"))
    out.push(`the request run links "${request.textContent}" to ${request.href}`);
  if (!drawn[2]?.innerText.includes("4 changed")) out.push(`the request run shows no progress: "${drawn[2]?.innerText}"`);
  for (const r of drawn) {
    if (/run-\d|ISS-\d/.test(r.innerText)) out.push(`a raw id shows: "${r.innerText}"`);
    if (r.getBoundingClientRect().right > window.innerWidth + 1) out.push("a run runs past the screen");
  }
  return out;
}

window.__witness = {
  cases: [
    { name: "wide-1440", width: 1440 },
    { name: "phone-390", width: 390, height: 844 },
  ],
  ready: () => Boolean(document.querySelector("[data-testid=device-row]")),
  stages: [
    {
      name: "detail",
      run: async () => {
        [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Manage")?.click();
        for (let i = 0; i < 20 && rows().length === 0; i += 1) await pause(150);
        await pause(300);
        return probe();
      },
    },
  ],
};

const root = document.getElementById("root");
if (!root) throw new Error("the witness page has no #root to mount into");
createRoot(root).render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <InRouter at="/runners" pattern="/runners">
      <main className="min-h-dvh bg-app" data-witness="page">{detail.render()}</main>
    </InRouter>
  </QueryClientProvider>,
);
