import type { ClientSettleRequest } from "@forge/contracts/client-seat";
import { useQuery } from "@tanstack/react-query";
import { readOf, useWrite } from "@/lib/api/query-kit";
import { clientSeatApi } from "./api";

const seatsKey = ["client-seat", "projects"] as const;
const homeKey = (slug: string | undefined) => ["client-seat", "home", slug] as const;

/** The projects the caller holds a client seat on; read only where `enabled`. */
export const useClientSeats = (enabled: boolean) => useQuery({ ...readOf(seatsKey, clientSeatApi.projects), enabled });

export const useClientHome = (slug: string | undefined) => useQuery(readOf(homeKey(slug), () => clientSeatApi.home(slug as string)));

export const useClientSettle = (slug: string) =>
  useWrite((v: { id: string; body: ClientSettleRequest }) => clientSeatApi.settle(slug, v.id, v.body), { shows: homeKey(slug) });

export const useClientAnswer = (slug: string) =>
  useWrite((v: { id: string; round: number; text: string }) => clientSeatApi.answer(slug, v.id, v.round, v.text), { shows: homeKey(slug) });
