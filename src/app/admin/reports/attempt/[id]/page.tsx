import { TRPCError } from "@trpc/server";
import {
  CheckCircle2,
  ChevronLeft,
  CircleDot,
  ClipboardX,
  EyeOff,
  FolderOpen,
  Lightbulb,
  MonitorPlay,
  XCircle,
} from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";

import { Markdown } from "~/components/markdown";
import { WatchTerminal } from "~/components/terminal/watch-terminal";
import { Badge } from "~/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { formatDateTime } from "~/lib/format";
import { cn } from "~/lib/utils";
import { api } from "~/trpc/server";
import { AttemptActions } from "./attempt-actions";
import { MarkStepDone } from "./mark-step-done";
import { SessionReplay } from "./session-replay";

const timeFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Vienna",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});
const dayFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Vienna",
  weekday: "short",
  day: "2-digit",
  month: "short",
});

export default async function AttemptPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string }>;
}) {
  const { id } = await params;
  const fromLive = (await searchParams).from === "live";
  const a = await api.report.attempt({ id }).catch((e: unknown) => {
    if (e instanceof TRPCError && e.code === "NOT_FOUND") notFound();
    throw e;
  });
  const passed = a.status === "PASSED";
  const failedCount = a.commands.filter(
    (c) => c.exitCode !== null && c.exitCode !== 0,
  ).length;
  const pasteAttempts = a.pasteEvents.reduce((n, e) => n + e.count, 0);

  return (
    <div className="flex flex-col gap-6">
      <div>
        <Link
          href={`/admin/reports/a/${a.assignment.id}${fromLive ? "/live" : ""}`}
          className="text-muted-foreground hover:text-foreground mb-2 inline-flex items-center gap-1 text-sm"
        >
          <ChevronLeft className="size-4" /> {a.assignment.title}
          {fromLive && " · live"}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold">{a.exercise.title}</h1>
          {passed ? (
            <Badge className="bg-primary/15 text-primary border-primary/30">
              <CheckCircle2 /> solved
            </Badge>
          ) : (
            <Badge
              variant="outline"
              className="border-amber-500/40 text-amber-400"
            >
              <CircleDot /> in progress
            </Badge>
          )}
        </div>
        <p className="text-muted-foreground mt-1 text-sm">
          <Link
            href={`/admin/reports/student/${a.student.id}?classId=${a.assignment.classId}`}
            className="text-foreground hover:text-primary font-medium"
          >
            {a.student.name}
          </Link>{" "}
          · {a.student.email} · {a.assignment.className} ·{" "}
          <Link
            href={`/admin/files/${a.student.id}?path=${encodeURIComponent(`exercises/${a.exercise.slug}`)}`}
            className="text-foreground hover:text-primary inline-flex items-center gap-1"
          >
            <FolderOpen className="size-3.5" /> Files
          </Link>
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Fact
          label={a.scoreOverride !== null ? "Points (manual)" : "Points"}
          value={`${a.score ?? 0}/${a.exercise.points}`}
        />
        <Fact label="Checks" value={a.checks} />
        <Fact label="Hints" value={`${a.hintsUsed}/${a.exercise.hintCount}`} />
        <Fact label="Resets" value={a.resets} />
        <Fact
          label="Commands"
          value={`${a.commands.length} (${failedCount} failed)`}
        />
        <Fact
          label={passed ? "Time to solve" : "Last activity"}
          value={
            passed && a.minutes !== null
              ? `${a.minutes} min`
              : formatDateTime(a.lastActivity)
          }
        />
      </div>

      <p className="text-muted-foreground -mt-3 text-xs">
        Started {formatDateTime(a.startedAt)}
        {a.finishedAt && <> · solved {formatDateTime(a.finishedAt)}</>}
        {a.assignment.dueAt && <> · due {formatDateTime(a.assignment.dueAt)}</>}
        {a.assignment.extraMinutes > 0 && (
          <> (incl. +{a.assignment.extraMinutes} min)</>
        )}
        {a.assignment.submittedAt && (
          <> · handed in {formatDateTime(a.assignment.submittedAt)}</>
        )}
      </p>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <MonitorPlay className="size-4" /> Live console
          </CardTitle>
        </CardHeader>
        <CardContent>
          <WatchTerminal userId={a.student.id} />
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-6">
          {a.focusEvents.length > 0 && (
            <Card className="border-amber-500/30">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <EyeOff className="size-4 text-amber-400" />
                  Left the exam window ({a.focusEvents.length})
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-muted-foreground text-xs">
                  Logged by the browser: switching tabs or apps, minimising, or
                  leaving fullscreen. A short blip can also be a notification or
                  a system dialog.
                </p>
                <ul className="divide-y rounded-md border text-sm">
                  {a.focusEvents.map((e) => (
                    <li
                      key={e.id}
                      className="flex flex-wrap gap-x-3 px-3 py-1.5"
                    >
                      <span className="text-muted-foreground w-36 shrink-0 tabular-nums">
                        {dayFmt.format(new Date(e.at))}{" "}
                        {timeFmt.format(new Date(e.at))}
                      </span>
                      <span className="flex-1">{focusLabel(e.type)}</span>
                      {e.seconds !== null && (
                        <span className="text-muted-foreground text-xs tabular-nums">
                          away{" "}
                          {e.seconds < 60
                            ? `${e.seconds} s`
                            : `${Math.round(e.seconds / 60)} min`}
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {a.pasteEvents.length > 0 && (
            <Card className="border-red-500/30">
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-base">
                  <ClipboardX className="size-4 text-red-400" />
                  Blocked paste attempts ({pasteAttempts})
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-3">
                <p className="text-muted-foreground text-xs">
                  Pasting was turned off for this assignment, so nothing was
                  pasted. Attempts within 10 s are grouped into one line.
                  &ldquo;Typed too fast&rdquo; can also come from very fast
                  typing or a held key.
                </p>
                <ul className="divide-y rounded-md border text-sm">
                  {a.pasteEvents.map((e) => (
                    <li
                      key={e.id}
                      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
                    >
                      <span className="text-muted-foreground w-36 shrink-0 tabular-nums">
                        {dayFmt.format(new Date(e.at))}{" "}
                        {timeFmt.format(new Date(e.at))}
                      </span>
                      <span className="flex-1">
                        {Object.entries(e.reasons)
                          .filter(([, n]) => n)
                          .map(
                            ([r, n]) =>
                              `${pasteReasonLabel(r)}${n && n > 1 ? ` ×${n}` : ""}`,
                          )
                          .join(", ")}
                      </span>
                      <span className="text-muted-foreground text-xs">
                        {e.bytes > 0 && <>{e.bytes} chars · </>}
                        {e.terminal === "playground"
                          ? "playground"
                          : `~/exercises/${e.terminal}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          {a.steps.length > 1 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Steps ({a.steps.filter((s) => s.status === "PASSED").length}/
                  {a.steps.length} solved)
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col divide-y p-0">
                {a.steps.map((s) => (
                  <details key={s.id} className="group px-6 py-2.5">
                    <summary className="flex cursor-pointer list-none items-center gap-3 text-sm">
                      {s.status === "PASSED" ? (
                        <CheckCircle2 className="text-primary size-4 shrink-0" />
                      ) : s.status ? (
                        <CircleDot className="size-4 shrink-0 text-amber-400" />
                      ) : (
                        <span className="text-muted-foreground/40 w-4 text-center">
                          ·
                        </span>
                      )}
                      <span className="flex-1">
                        {s.index + 1}. {s.title}
                      </span>
                      <span className="text-muted-foreground hidden text-xs sm:inline">
                        {s.status
                          ? `${s.checks} checks · ${s.hintsUsed}/${s.hintCount} hints${s.passedAt ? ` · solved ${formatDateTime(s.passedAt)}` : ""}`
                          : "not started"}
                      </span>
                      <span
                        className="w-14 text-right tabular-nums"
                        title={
                          s.status === "PASSED" && s.earned < s.points
                            ? `${s.hintsAtPass} hint(s) before solving, −${a.assignment.hintPenalty}% each`
                            : undefined
                        }
                      >
                        {s.earned}/{s.points}
                      </span>
                      {(s.status !== "PASSED" || s.skipped) && (
                        <MarkStepDone
                          attemptId={a.id}
                          stepId={s.id}
                          title={`${s.index + 1}. ${s.title}`}
                          undo={s.skipped}
                        />
                      )}
                    </summary>
                    <StepTask
                      description={s.description}
                      hints={s.hints}
                      hintsUsed={s.hintsUsed}
                    />
                    <CheckHistory
                      runs={s.checkHistory}
                      fallback={s.checkOutput}
                    />
                  </details>
                ))}
              </CardContent>
            </Card>
          )}

          {a.steps.length === 1 &&
            (a.steps[0]!.description.trim() ||
              a.steps[0]!.hints.length > 0) && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Task</CardTitle>
                </CardHeader>
                <CardContent>
                  <StepTask
                    description={a.steps[0]!.description}
                    hints={a.steps[0]!.hints}
                    hintsUsed={a.steps[0]!.hintsUsed}
                    bare
                  />
                </CardContent>
              </Card>
            )}

          {a.steps.length <= 1 && a.checkOutput !== null && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  Checks
                  {a.steps[0]?.checkHistory.length
                    ? ` (${a.steps[0].checkHistory.length})`
                    : ""}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <CheckHistory
                  runs={a.steps[0]?.checkHistory ?? []}
                  fallback={a.checkOutput}
                />
              </CardContent>
            </Card>
          )}

          <SessionReplay
            commands={a.commands}
            activity={a.activity}
            focusEvents={a.focusEvents}
            pasteEvents={a.pasteEvents}
            steps={a.steps.map((s) => ({
              id: s.id,
              index: s.index,
              title: s.title,
              hintCount: s.hintCount,
            }))}
          />

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Command history</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              {a.commands.length === 0 ? (
                <p className="text-muted-foreground px-6 pb-6 text-sm">
                  No commands recorded yet. (Commands are collected from the
                  student&apos;s shell whenever they check or reset.)
                </p>
              ) : (
                <div className="overflow-x-auto bg-[#0a0a0a] px-4 py-3 font-mono text-xs leading-6">
                  {a.commands.map((c, i) => {
                    const prev = a.commands[i - 1];
                    const newDay =
                      !prev ||
                      dayFmt.format(new Date(prev.at)) !==
                        dayFmt.format(new Date(c.at));
                    const gapMin = prev
                      ? (new Date(c.at).getTime() -
                          new Date(prev.at).getTime()) /
                        60_000
                      : 0;
                    const failed = c.exitCode !== null && c.exitCode !== 0;
                    return (
                      <div key={c.id}>
                        {newDay && (
                          <div className="text-muted-foreground mt-1 mb-1 border-b border-white/10 pb-1">
                            {dayFmt.format(new Date(c.at))}
                          </div>
                        )}
                        {!newDay && gapMin >= 10 && (
                          <div className="text-muted-foreground/60 my-1 text-center">
                            · · · {Math.round(gapMin)} min pause · · ·
                          </div>
                        )}
                        <div className="flex gap-3 whitespace-pre">
                          <span className="text-muted-foreground/60 shrink-0">
                            {timeFmt.format(new Date(c.at))}
                          </span>
                          <span className="shrink-0 text-sky-400">
                            {c.cwd}$
                          </span>
                          <span
                            className={cn(
                              "flex-1",
                              failed ? "text-red-400" : "text-neutral-200",
                            )}
                          >
                            {c.command}
                          </span>
                          {failed && (
                            <span className="shrink-0 text-red-400/80">
                              exit {c.exitCode}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </div>
        <div className="flex flex-col gap-6">
          {Object.keys(a.vars).length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">
                  This student&apos;s values
                </CardTitle>
              </CardHeader>
              <CardContent>
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
                  {Object.entries(a.vars).map(([k, v]) => (
                    <div key={k} className="contents">
                      <dt className="text-muted-foreground font-mono">{k}</dt>
                      <dd className="font-mono break-all">{v}</dd>
                    </div>
                  ))}
                </dl>
              </CardContent>
            </Card>
          )}
          <AttemptActions
            attemptId={a.id}
            assignmentId={a.assignment.id}
            studentId={a.student.id}
            maxPoints={a.exercise.points}
            computedScore={a.steps.reduce((n, s) => n + s.earned, 0)}
            scoreOverride={a.scoreOverride}
            feedback={a.feedback}
            maxChecks={a.assignment.maxChecks}
            extraChecks={a.extraChecks}
            extraMinutes={a.assignment.extraMinutes}
            hasDueDate={a.assignment.baseDueAt !== null}
            exam={a.assignment.mode === "EXAM"}
            submittedAt={a.assignment.submittedAt}
          />
          {a.steps.length === 1 &&
            (a.steps[0]!.status !== "PASSED" || a.steps[0]!.skipped) && (
              <div className="flex justify-end">
                <MarkStepDone
                  attemptId={a.id}
                  stepId={a.steps[0]!.id}
                  title={a.steps[0]!.title}
                  undo={a.steps[0]!.skipped}
                  label={
                    a.steps[0]!.skipped
                      ? "Undo “marked as done”"
                      : "Mark exercise as done"
                  }
                />
              </div>
            )}
        </div>
      </div>
    </div>
  );
}

/** The step's task text and hints, as the student sees them. */
function StepTask({
  description,
  hints,
  hintsUsed,
  bare = false,
}: {
  description: string;
  hints: string[];
  hintsUsed: number;
  bare?: boolean;
}) {
  if (!description.trim() && hints.length === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-col gap-3",
        !bare && "bg-muted/20 mt-2 rounded-md border p-3",
      )}
    >
      {description.trim() && <Markdown>{description}</Markdown>}
      {hints.length > 0 && (
        <ol className="flex flex-col gap-1.5">
          {hints.map((h, i) => {
            const used = i < hintsUsed;
            return (
              <li key={i} className="flex gap-2 text-sm">
                <Lightbulb
                  className={cn(
                    "mt-0.5 size-3.5 shrink-0",
                    used ? "text-amber-400" : "text-muted-foreground/50",
                  )}
                />
                <div className="min-w-0 flex-1">
                  <div className="text-muted-foreground text-xs">
                    Hint {i + 1}
                    {used ? " · opened by the student" : ""}
                  </div>
                  <Markdown>{h}</Markdown>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

type CheckRun = {
  id: string;
  at: Date;
  auto: boolean;
  ok: boolean | null;
  output: string;
};

/** Every check on a step, newest first; the newest is open. */
function CheckHistory({
  runs,
  fallback,
}: {
  runs: CheckRun[];
  fallback: string | null;
}) {
  if (runs.length === 0) {
    return (
      <pre className="bg-muted/40 mt-2 rounded-md p-3 font-mono text-xs whitespace-pre-wrap">
        {fallback ?? "(not checked yet)"}
      </pre>
    );
  }
  const newestFirst = [...runs].reverse();
  return (
    <ol className="mt-2 flex flex-col gap-1.5">
      {newestFirst.map((r, i) => (
        <li key={r.id}>
          <details open={i === 0} className="group/run">
            <summary className="hover:bg-muted/40 flex cursor-pointer list-none items-center gap-2 rounded-md px-2 py-1 text-xs">
              {r.ok ? (
                <CheckCircle2 className="text-primary size-3.5 shrink-0" />
              ) : (
                <XCircle className="size-3.5 shrink-0 text-red-400" />
              )}
              <span className="font-medium">
                Check {runs.length - i}
                {r.auto && " (auto)"}
              </span>
              <span className="text-muted-foreground tabular-nums">
                {dayFmt.format(new Date(r.at))} {timeFmt.format(new Date(r.at))}
              </span>
              <span
                className={cn(
                  "ml-auto",
                  r.ok ? "text-primary" : "text-red-400",
                )}
              >
                {r.ok ? "passed" : "failed"}
              </span>
            </summary>
            <pre className="bg-muted/40 mt-1 rounded-md p-3 font-mono text-xs whitespace-pre-wrap">
              {r.output || "(no output)"}
            </pre>
          </details>
        </li>
      ))}
    </ol>
  );
}

function focusLabel(type: string) {
  switch (type) {
    case "BLUR":
      return "Window lost focus";
    case "HIDDEN":
      return "Tab hidden / minimised";
    case "FULLSCREEN_EXIT":
      return "Left fullscreen";
    default:
      return type;
  }
}

function pasteReasonLabel(reason: string) {
  switch (reason) {
    case "paste":
      return "Paste";
    case "drop":
      return "Drag & drop";
    case "shortcut":
      return "Paste shortcut";
    case "bracketed":
      return "Paste (bypassed browser)";
    case "chunk":
      return "Large input (bypassed browser)";
    case "speed":
      return "Typed too fast";
    default:
      return reason;
  }
}

function Fact({ label, value }: { label: string; value: string | number }) {
  return (
    <Card className="py-3">
      <CardContent className="px-4">
        <div className="text-muted-foreground text-xs">{label}</div>
        <div className="font-semibold tabular-nums">{value}</div>
      </CardContent>
    </Card>
  );
}
