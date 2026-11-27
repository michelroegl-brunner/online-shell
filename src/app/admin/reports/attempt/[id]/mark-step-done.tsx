"use client";

import { CheckCheck, Loader2, Undo2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";

import { Button } from "~/components/ui/button";
import { api } from "~/trpc/react";

/**
 * Teacher: mark one step as done for the student (skip it), or undo that
 * (`undo`) for a step a teacher marked done.
 */
export function MarkStepDone({
  attemptId,
  stepId,
  title,
  undo = false,
  label,
}: {
  attemptId: string;
  stepId: string;
  title: string;
  undo?: boolean;
  label?: string;
}) {
  const router = useRouter();
  const opts = {
    onError: (e: { message: string }) => toast.error(e.message),
    onSuccess: () => {
      toast.success(
        undo ? `"${title}" is open again` : `"${title}" marked as done`,
      );
      router.refresh();
    },
  };
  const mark = api.manage.markStepDone.useMutation(opts);
  const unmark = api.manage.undoStepDone.useMutation(opts);
  const pending = mark.isPending || unmark.isPending;

  return (
    <Button
      size="sm"
      variant="ghost"
      className="h-7 px-2 text-xs"
      disabled={pending}
      title={
        undo
          ? "Undo: the step is open again and gives no points until solved"
          : "Count this step as solved; the next step unlocks for the student"
      }
      onClick={(e) => {
        // Inside <summary>: don't toggle the details.
        e.preventDefault();
        e.stopPropagation();
        const question = undo
          ? `Undo "done" for "${title}"? The step is open again and its points are removed until the student solves it.`
          : `Mark "${title}" as done for this student? It counts as solved (with its points) and the next step unlocks.`;
        if (!window.confirm(question)) return;
        (undo ? unmark : mark).mutate({ attemptId, stepId });
      }}
    >
      {pending ? (
        <Loader2 className="animate-spin" />
      ) : undo ? (
        <Undo2 />
      ) : (
        <CheckCheck />
      )}
      {label ?? (undo ? "Undo done" : "Mark done")}
    </Button>
  );
}
