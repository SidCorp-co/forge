import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useClientSeatOnly } from "./-client-seat";

const state = vi.hoisted(() => ({ projects: [] as unknown[], seats: { isPending: false, data: { projects: [] as { slug: string }[] } }, replace: vi.fn() }));

vi.mock("@/features/projects", () => ({ useProjects: () => ({ data: state.projects }) }));
vi.mock("@/features/client-seat", () => ({ useClientSeats: () => state.seats }));
vi.mock("@/lib/navigation/router", () => ({ useRouter: () => ({ replace: state.replace }) }));

afterEach(() => {
  state.replace.mockClear();
});

describe("a client seat never sees the workspace shell", () => {
  it("is held off the shell and sent to its project", () => {
    state.projects = [];
    state.seats = { isPending: false, data: { projects: [{ slug: "acme" }] } };
    const { result } = renderHook(() => useClientSeatOnly(true));
    expect(result.current).toBe(true);
    expect(state.replace).toHaveBeenCalledWith("/client/acme");
  });

  it("is held off while its seats are still being read", () => {
    state.projects = [];
    state.seats = { isPending: true, data: { projects: [] } };
    expect(renderHook(() => useClientSeatOnly(true)).result.current).toBe(true);
  });

  it("leaves a person with a project, or with no seat, in the shell", () => {
    state.projects = [{}];
    state.seats = { isPending: false, data: { projects: [{ slug: "acme" }] } };
    expect(renderHook(() => useClientSeatOnly(true)).result.current).toBe(false);
    state.projects = [];
    state.seats = { isPending: false, data: { projects: [] } };
    expect(renderHook(() => useClientSeatOnly(true)).result.current).toBe(false);
    expect(state.replace).not.toHaveBeenCalled();
  });
});
