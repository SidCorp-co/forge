// The undo of a drop made by mistake (ISS-2314). Core alone decides eligibility: a refusal, the
// expired window among them, is shown in its own words.

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/design";
import { formatApiError } from "@/lib/api/error";
import { useCopy } from "@/lib/i18n/interface-language";
import { useToast } from "@/providers/toast-provider";
import { issuesApi } from "../api";
import { issueKeys } from "../queries";
import { TransitionReasonDialog } from "./transition-reason-dialog";

export function UndoDrop({ issueId, offered }: { issueId: string; offered: boolean }) {
  const t = useCopy();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const undo = useMutation({
    mutationFn: (reason: string) => issuesApi.undoDrop(issueId, reason),
    onSuccess: () => {
      setOpen(false);
      toast({ title: t("issues.toast.dropUndone"), tone: "success" });
      for (const queryKey of [issueKeys.all, ["issue", issueId], ["activities", issueId]]) {
        void qc.invalidateQueries({ queryKey });
      }
    },
    onError: (err) => toast({ title: t("issues.toast.updateFailed"), description: formatApiError(err), tone: "error" }),
  });
  if (!offered) return null;
  return (
    <div className="mt-3">
      <Button type="button" variant="ghost" onClick={() => setOpen(true)}>
        {t("issues.reason.undo_drop.confirm")}
      </Button>
      <TransitionReasonDialog
        status={open ? "undo_drop" : null}
        loading={undo.isPending}
        failure={undo.error}
        onConfirm={(reason) => undo.mutate(reason)}
        onClose={() => setOpen(false)}
      />
    </div>
  );
}
