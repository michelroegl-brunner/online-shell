import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";

import { WebSocketServer, type RawData, type WebSocket } from "ws";
import { z } from "zod";

import {
  type AttachClaims,
  isAuthorizedApiCall,
  verifyAttachToken,
  verifyWatchToken,
} from "./auth.js";
import {
  docker,
  ensureBox,
  execIn,
  execStream,
  hasInternet,
  HttpError,
  lastActivityOf,
  openPty,
  reap,
  removeBox,
  runOnline,
  setInternet,
  touch,
} from "./boxes.js";
import { config } from "./config.js";
import {
  ensureExtras,
  extrasStatus,
  isPackageName,
  MAX_PACKAGES,
  setPackages,
  toolsFor,
} from "./images.js";
import { type PasteReason, pasteReporter } from "./paste-report.js";
import { commandSniffer } from "./commands.js";
import {
  addWatcher,
  closeSession,
  controlResponse,
  controlRevoke,
  openSession,
  openTerminals,
  sessionInput,
  sessionOutput,
  sessionResize,
} from "./watch.js";

// ── small HTTP helpers ──

function send(res: ServerResponse, status: number, body: unknown) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJson(req: IncomingMessage, limit = 256 * 1024) {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new HttpError(413, "body too large");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

const shellSchema = z.enum(["BASH", "PWSH"]);
/** No shell: reuse whatever box runs (or start a bash one). */
const createBoxBody = z.object({
  userId: z.string(),
  shell: shellSchema.optional(),
});
const execBody = z.object({
  /** Script source, run via `bash -c` or `pwsh -Command`. */
  script: z.string().max(100_000),
  interpreter: z.enum(["bash", "pwsh"]).default("bash"),
  user: z.enum(["root", "student"]).default("student"),
  timeoutMs: z.number().int().min(100).max(120_000).default(30_000),
  workdir: z.string().startsWith("/").optional(),
  /**
   * Run in a throwaway container with internet access that shares the home
   * volume (setup scripts that download files), not in the offline box.
   */
  internet: z.boolean().default(false),
  /** Image for the `internet` helper container. */
  shell: shellSchema.default("BASH"),
});
const internetBody = z.object({ online: z.boolean() });
const extrasBody = z.object({
  packages: z
    .array(
      z.string().refine(isPackageName, "invalid package name (apt naming)"),
    )
    .max(MAX_PACKAGES),
});

/** Normalized absolute path inside /home/student (no `..`). */
function homePath(raw: string | null) {
  const HOME = "/home/student";
  if (!raw?.startsWith(HOME)) throw new HttpError(400, "invalid path");
  const rest = raw.slice(HOME.length);
  if (rest && !rest.startsWith("/")) throw new HttpError(400, "invalid path");
  const segs = rest.split("/").filter(Boolean);
  if (segs.some((s) => s === "." || s === ".." || s.includes("\0")))
    throw new HttpError(400, "invalid path");
  return [HOME, ...segs].join("/");
}

// ── internal REST API (web app only, bearer RUNNER_SECRET) ──

async function handle(req: IncomingMessage, res: ServerResponse) {
  const url = new URL(req.url ?? "/", "http://runner");
  const parts = url.pathname.split("/").filter(Boolean);

  if (req.method === "GET" && url.pathname === "/health") {
    const dockerOk = await docker.ping().then(
      () => true,
      () => false,
    );
    return send(res, dockerOk ? 200 : 503, { ok: dockerOk });
  }

  if (!isAuthorizedApiCall(req))
    return send(res, 401, { error: "unauthorized" });

  // POST /boxes  { userId, shell }
  if (req.method === "POST" && parts.length === 1 && parts[0] === "boxes") {
    const body = createBoxBody.parse(await readJson(req));
    const box = await ensureBox(body.userId, body.shell);
    return send(res, 200, { box });
  }

  // POST /boxes/:userId/exec  { script, interpreter, user, timeoutMs }
  if (
    req.method === "POST" &&
    parts.length === 3 &&
    parts[0] === "boxes" &&
    parts[2] === "exec"
  ) {
    const userId = parts[1]!;
    const body = execBody.parse(await readJson(req));
    const cmd =
      body.interpreter === "pwsh"
        ? ["pwsh", "-NoLogo", "-NonInteractive", "-Command", body.script]
        : ["bash", "-c", body.script];
    touch(userId);
    const opts = {
      cmd,
      user: body.user,
      timeoutMs: body.timeoutMs,
      workdir: body.workdir,
    };
    const result = body.internet
      ? await runOnline(userId, body.shell, opts)
      : await execIn(userId, opts);
    return send(res, 200, result);
  }

  // PUT /boxes/:userId/internet  { online } → connect / disconnect the box
  // GET /boxes/:userId/internet → { online }
  if (
    parts.length === 3 &&
    parts[0] === "boxes" &&
    parts[2] === "internet" &&
    (req.method === "PUT" || req.method === "GET")
  ) {
    const userId = parts[1]!;
    if (req.method === "PUT") {
      const body = internetBody.parse(await readJson(req));
      await setInternet(userId, body.online);
    }
    return send(res, 200, { online: await hasInternet(userId) });
  }

  // GET /boxes/:userId/download?path=/home/student/… → the file's bytes, or
  // a .tar.gz of a folder. Runs as the student, so only what they can read.
  if (
    req.method === "GET" &&
    parts.length === 3 &&
    parts[0] === "boxes" &&
    parts[2] === "download"
  ) {
    const userId = parts[1]!;
    const path = homePath(url.searchParams.get("path"));
    await ensureBox(userId);
    const kind = await execIn(userId, {
      cmd: [
        "bash",
        "-c",
        'if [ -d "$1" ]; then echo dir; elif [ -f "$1" ]; then echo file; fi',
        "oshell",
        path,
      ],
    });
    const k = kind.stdout.trim();
    if (k !== "dir" && k !== "file") throw new HttpError(404, "not found");
    res.writeHead(200, {
      "content-type":
        k === "dir" ? "application/gzip" : "application/octet-stream",
      "x-oshell-kind": k,
    });
    // Size caps: files 50 MB, folders 100 MB compressed.
    const script =
      k === "dir"
        ? 'cd -- "$(dirname -- "$1")" && tar -czf - -- "$(basename -- "$1")" 2>/dev/null | head -c 104857600'
        : 'head -c 52428800 -- "$1"';
    touch(userId);
    await execStream(
      userId,
      { cmd: ["bash", "-c", script, "oshell", path] },
      res,
    );
    res.end();
    return;
  }

  // GET /images/:shell/tools → executables + apt packages new boxes get
  if (
    req.method === "GET" &&
    parts.length === 3 &&
    parts[0] === "images" &&
    parts[2] === "tools"
  ) {
    const shell = shellSchema.parse(parts[1]);
    return send(res, 200, await toolsFor(shell));
  }

  // GET /images/extras → admin's extra packages + build status
  // PUT /images/extras { packages } → save the list and (re)build
  if (url.pathname === "/images/extras") {
    if (req.method === "PUT") {
      const body = extrasBody.parse(await readJson(req));
      void setPackages(body.packages).catch((e: unknown) =>
        console.error("[images] build failed", e),
      );
      return send(res, 202, await extrasStatus());
    }
    if (req.method === "GET") return send(res, 200, await extrasStatus());
  }

  // GET /sessions → students with open terminals (+ last input time)
  if (req.method === "GET" && url.pathname === "/sessions") {
    return send(res, 200, {
      sessions: openTerminals().map((t) => ({
        ...t,
        lastActivity: lastActivityOf(t.userId),
      })),
    });
  }

  // DELETE /boxes/:userId
  if (req.method === "DELETE" && parts.length === 2 && parts[0] === "boxes") {
    await removeBox(parts[1]!);
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: "not found" });
}

const server = createServer((req, res) => {
  handle(req, res).catch((err: unknown) => {
    if (err instanceof HttpError)
      return send(res, err.status, { error: err.message });
    if (err instanceof z.ZodError)
      return send(res, 400, { error: err.flatten() });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 404) return send(res, 404, { error: "box not found" });
    console.error("[http]", err);
    send(res, 500, { error: "internal error" });
  });
});

// ── terminal WebSocket: /attach?token=…&cols=…&rows=… ──
// Protocol: binary frames = terminal bytes (both directions);
// text frames client→server = JSON control ({type:"resize",cols,rows} /
//   {type:"paste-attempt",reason,bytes} when the browser blocked a paste /
//   {type:"run",what:"crun"} from the C editor's Run button /
//   {type:"run",what:"script",file} from the script editor's Run button);
// text frames server→client = JSON status ({type:"ready"} / {type:"exit"}),
//   plus watch/take-over notices (see watch.ts).

const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url ?? "/", "http://runner");
  const origin = req.headers.origin ?? "";
  const isWatch = url.pathname === "/watch";
  if (
    (url.pathname !== "/attach" && !isWatch) ||
    !config.ALLOWED_ORIGINS.includes(origin)
  ) {
    socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
    socket.destroy();
    return;
  }
  if (isWatch) {
    verifyWatchToken(url.searchParams.get("token") ?? "").then(
      ({ userId, name }) =>
        wss.handleUpgrade(req, socket, head, (ws) =>
          addWatcher(userId, ws, name),
        ),
      () => {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
      },
    );
    return;
  }
  verifyAttachToken(url.searchParams.get("token") ?? "").then(
    (claims) =>
      wss.handleUpgrade(req, socket, head, (ws) => {
        void attach(ws, claims, url.searchParams);
      }),
    () => {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
    },
  );
});

/**
 * Typing sends one key (or one escape sequence) per message; a paste
 * arrives as one big chunk, often wrapped in bracketed-paste markers.
 * Terminal replies (device attributes, OSC colour answers) start with ESC
 * and may be longer, so those are let through.
 */
const PASTE_START = Buffer.from("\x1b[200~");
const MAX_TYPED_BYTES = 24;
function pastedReason(buf: Buffer): PasteReason | null {
  if (buf.includes(PASTE_START)) return "bracketed";
  return buf.length > MAX_TYPED_BYTES && buf[0] !== 0x1b ? "chunk" : null;
}

/**
 * Typing-speed limit while pasting is forbidden, so a modified client
 * can't just split a paste into small frames. Token bucket per
 * connection: a short burst, then ~40 bytes/s sustained — above fast human
 * typing (incl. held arrow keys), far below a paste. Excess is dropped.
 * Keystroke injectors at "human" speed can't be told apart (documented).
 */
const TYPING_BURST_BYTES = 64;
const TYPING_BYTES_PER_SEC = 40;
function typingLimiter() {
  let tokens = TYPING_BURST_BYTES;
  let last = Date.now();
  return (bytes: number) => {
    const now = Date.now();
    tokens = Math.min(
      TYPING_BURST_BYTES,
      tokens + ((now - last) / 1000) * TYPING_BYTES_PER_SEC,
    );
    last = now;
    if (bytes > tokens) return false;
    tokens -= bytes;
    return true;
  };
}

/** Script editor's Run: like the editor's paths (one optional folder). */
const RUN_SCRIPT_RE =
  /^(?:[A-Za-z0-9_][\w.-]{0,60}\/)?[A-Za-z0-9_][\w.-]{0,60}\.(?:sh|ps1)$/;

/** The line the Run button types for a script, in the terminal's shell. */
function runScriptCommand(shell: "BASH" | "PWSH", file: string) {
  if (file.endsWith(".sh")) return `bash ./${file}\r`;
  return shell === "PWSH" ? `./${file}\r` : `pwsh -NoProfile -File ./${file}\r`;
}

const controlMsg = z.discriminatedUnion("type", [
  z.object({ type: z.literal("resize"), cols: z.number(), rows: z.number() }),
  // The browser blocked a paste/drop/shortcut itself (nothing was sent).
  z.object({
    type: z.literal("paste-attempt"),
    reason: z.enum(["paste", "drop", "shortcut"]),
    bytes: z.number().int().nonnegative().max(10_000_000).default(0),
  }),
  // Take over (watch.ts): the student answers a teacher's request / ends it.
  z.object({ type: z.literal("control-response"), allow: z.boolean() }),
  z.object({ type: z.literal("control-revoke") }),
  // Editor's Run button: interrupt what runs, then type a FIXED command
  // (never client text, so this is no way around the paste rules). Scripts:
  // only a strictly validated file name goes into the command.
  z.object({
    type: z.literal("run"),
    what: z.enum(["crun", "script"]),
    file: z.string().regex(RUN_SCRIPT_RE).optional(),
  }),
]);

/** Commands the "run" control message may type, by name. */
const RUN_COMMANDS = { crun: "crun\r" } as const;

async function attach(
  ws: WebSocket,
  { userId, shell, cwd, allowPaste, pasteBlockFrom, internet }: AttachClaims,
  params: URLSearchParams,
) {
  // Paste policy can tighten during the session: a no-paste assignment
  // that opens later (pasteBlockFrom) switches this terminal to "blocked".
  const pasteBlocked = () =>
    !allowPaste ||
    (pasteBlockFrom !== undefined && Date.now() >= pasteBlockFrom);
  const withinTypingSpeed = typingLimiter();
  const report = pasteReporter(userId, cwd);
  let blockTimer: NodeJS.Timeout | undefined;
  const cols = Number(params.get("cols") ?? 80);
  const rows = Number(params.get("rows") ?? 24);

  let pty;
  try {
    pty = await openPty(userId, shell, cols, rows, cwd);
  } catch (err) {
    console.error("[attach] failed", err);
    ws.close(1011, "could not start box");
    return;
  }
  const { stream, resize, release } = pty;
  // The newest terminal decides: a step with internet access turns it on,
  // anything else (other exercise, playground) turns it off again.
  try {
    await setInternet(userId, internet);
  } catch (err) {
    console.error("[attach] internet switch failed", err);
  }
  const session = openSession(
    userId,
    cwd ?? "/home/student",
    cols,
    rows,
    ws,
    // A teacher the student handed control to types here (no paste limit).
    (b) => {
      touch(userId);
      stream.write(b);
    },
  );
  // Strips the hooks' command markers and records them (commands.ts).
  const output = commandSniffer(userId, (chunk) => {
    sessionOutput(session, chunk);
    if (ws.readyState === ws.OPEN) ws.send(chunk, { binary: true });
  });
  ws.send(JSON.stringify({ type: "ready" }));

  // Tell the browser when the policy flips, so it blocks paste and shows
  // the badge too (setTimeout max ≈ 24.8 days; later ones apply on the
  // next connect anyway).
  if (allowPaste && pasteBlockFrom !== undefined) {
    const delay = pasteBlockFrom - Date.now();
    if (delay > 0 && delay < 2 ** 31 - 1) {
      blockTimer = setTimeout(() => {
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "paste-policy", allowed: false }));
        }
      }, delay);
    }
  }

  stream.on("data", (chunk: Buffer) => output(chunk));
  stream.on("end", () => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify({ type: "exit" }));
      ws.close(1000, "shell exited");
    }
  });
  stream.on("error", () => ws.close(1011, "stream error"));

  ws.on("message", (data: RawData, isBinary: boolean) => {
    const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data);
    if (isBinary) {
      // The browser already blocks paste; this catches clients that don't.
      const blocked =
        pasteBlocked() &&
        (pastedReason(buf) ??
          (withinTypingSpeed(buf.length) ? null : ("speed" as const)));
      if (blocked) {
        report.add(blocked, buf.length);
        if (ws.readyState === ws.OPEN) {
          ws.send(JSON.stringify({ type: "paste-blocked" }));
        }
        return;
      }
      touch(userId);
      sessionInput(session);
      stream.write(buf);
      return;
    }
    try {
      const msg = controlMsg.parse(JSON.parse(buf.toString("utf8")));
      if (msg.type === "resize") {
        void resize(msg.cols, msg.rows);
        sessionResize(session, msg.cols, msg.rows);
      } else if (msg.type === "control-response") {
        controlResponse(session, msg.allow);
      } else if (msg.type === "control-revoke") {
        controlRevoke(session);
      } else if (msg.type === "run") {
        if (msg.what === "script" && !msg.file) return;
        touch(userId);
        sessionInput(session);
        // Ctrl+C first (a running program / a half-typed line); the tty
        // drops pending input on SIGINT, so type the command a bit later.
        stream.write("\x03");
        setTimeout(() => {
          if (ws.readyState !== ws.OPEN) return;
          stream.write(
            msg.what === "script" && msg.file
              ? runScriptCommand(shell, msg.file)
              : RUN_COMMANDS.crun,
          );
        }, 150);
      } else if (pasteBlocked()) report.add(msg.reason, msg.bytes);
    } catch {
      /* ignore unknown control messages */
    }
  });

  // Keep-alive so proxies don't drop idle terminals.
  let alive = true;
  ws.on("pong", () => (alive = true));
  const ping = setInterval(() => {
    if (!alive) return ws.terminate();
    alive = false;
    ws.ping();
  }, 30_000);

  ws.on("close", () => {
    clearInterval(ping);
    closeSession(session);
    if (blockTimer) clearTimeout(blockTimer);
    report.flush();
    stream.end();
    release();
  });
}

// ── start ──

server.listen(config.PORT, () => {
  console.log(`[runner] listening on :${config.PORT}`);
});

// Extra packages: rebuild if a deploy replaced the base images.
ensureExtras().catch((e: unknown) => console.error("[images] startup", e));

setInterval(() => {
  reap().catch((e: unknown) => console.error("[reaper]", e));
}, 60_000);

for (const sig of ["SIGINT", "SIGTERM"] as const) {
  process.on(sig, () => {
    console.log(`[runner] ${sig}, shutting down (boxes keep running)`);
    server.close();
    process.exit(0);
  });
}
