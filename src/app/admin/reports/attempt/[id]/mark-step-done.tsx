"use client";

import { CheckCheck, Loader2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { api } from "~/trpc/react";

/** Teacher: mark one step as done for the student (skip it). */
export function MarkStepDone({
  attemptId,
  stepId,
  title,
  label = "Mark done",
}: {
  attemptId: string;
  stepId: string;
  title: string;
  label?: string;
}) {
  const router = useRouter();
  const mark = api.manage.markStepDone.useMutation({
    onError: (e) => toast.error(e.message),
    onSuccess: () => {
      toast.success(`"${title}" marked as done`);
      router.refresh();
    },
  });
  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 px-2 text-xs"
      disabled={mark.isPending}
      title="Count this step as solved; the next step unlocks for the student"
      onClick={(e) => {
        // Inside <summary>: don't toggle the details.
        e.preventDefault();
        e.stopPropagation();
        if (
          !window.confirm(
            `Mark "${title}" as done for this student? It counts as solved (with its points) and the next step unlocks.`,
          )
        ) {
          return;
        }
        mark.mutate({ attemptId, stepId });
      }}
    >
      {mark.isPending ? <Loader2 className="animate-spin" /> : <CheckCheck />}
      {label}
    </Button>
  );
}
