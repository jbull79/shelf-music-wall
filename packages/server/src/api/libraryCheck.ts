import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { CheckState } from "../catalog/libraryCheck.js";

/** What the routes need of the library check (catalog/libraryCheck.ts). */
export interface LibraryCheckDeps {
  libraryCheck: {
    state(): CheckState;
    tick(ids: string[], ticked: boolean): void;
    fix(ids: string[], opts: { again: boolean }): Promise<void>;
    undoCorrection(id: string): Promise<boolean>;
    /** Every playlist file offered, made into a playlist (spec 2026-10-24). */
    addAll(): Promise<number>;
    /** A playlist file not to be suggested again. False: no such finding. */
    ignoreFile(id: string): boolean;
    /** "Leave it": a finding left as it is, and back again. False: no such finding. */
    leave(id: string): boolean;
    listAgain(id: string): boolean;
    /** A new library's summary, seen (spec 2026-10-24). */
    summarySeen(sourceId: number): void;
    /** The wall opened Settings for a new library: not again, even after a restart (review M4). */
    summaryOpened(sourceId: number): void;
  };
}

const tickBody = z.object({ ids: z.array(z.string()).min(1), ticked: z.boolean() });
// `again`: a row's own button, trying a fix that could not be sure once more.
const fixBody = z.union([z.object({ ids: z.array(z.string()).min(1), again: z.boolean().optional() }), z.object({ all: z.literal(true) })]);
const undoBody = z.object({ id: z.string().min(1) });
const ignoreBody = z.object({ id: z.string().min(1) });
const seenBody = z.object({ sourceId: z.number().int().positive() });
/** Asked about one at a time: never part of "all". */
const FILE_KINDS = new Set(["playlist", "stray"]);

/**
 * The library check: what it found, a tick, and a fix. A fix answers at once and runs in the
 * background (an undo syncs, a cover lookup waits on the network); its progress is GET's
 * `fixing` and each finding's `error`. An undo takes back one fix's Shelf-side corrections.
 */
export function registerLibraryCheckRoutes(app: FastifyInstance, deps: LibraryCheckDeps): void {
  const { libraryCheck } = deps;
  app.get("/api/library/check", async () => libraryCheck.state());

  app.post("/api/library/check/tick", async (req, reply) => {
    const parsed = tickBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid tick" });
    libraryCheck.tick(parsed.data.ids, parsed.data.ticked);
    return libraryCheck.state();
  });

  app.post("/api/library/check/fix", async (req, reply) => {
    const parsed = fixBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid fix" });
    const ids = "all" in parsed.data
      ? libraryCheck.state().findings.filter((f) => !FILE_KINDS.has(f.kind)).map((f) => f.id)
      : parsed.data.ids;
    const again = "again" in parsed.data && parsed.data.again === true;
    void libraryCheck.fix(ids, { again }).catch((e) => console.error(`library check: fix failed — ${e}`));
    return reply.code(202).send({ ok: true });
  });

  // Playlist files (spec 2026-10-24): one not to be suggested again, and every offered one added.
  app.post("/api/library/check/ignore", async (req, reply) => {
    const parsed = ignoreBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid ignore" });
    if (!libraryCheck.ignoreFile(parsed.data.id)) return reply.code(404).send({ error: "no such playlist file" });
    return libraryCheck.state();
  });

  // "Leave it" (2026-11-27): a finding a person has looked at and left as it is, and back again
  app.post("/api/library/check/leave", async (req, reply) => {
    const parsed = ignoreBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid leave" });
    if (!libraryCheck.leave(parsed.data.id)) return reply.code(404).send({ error: "no such finding" });
    return libraryCheck.state();
  });

  app.post("/api/library/check/list-again", async (req, reply) => {
    const parsed = ignoreBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid list again" });
    if (!libraryCheck.listAgain(parsed.data.id)) return reply.code(404).send({ error: "no such finding left" });
    return libraryCheck.state();
  });

  app.post("/api/library/check/summary/seen", async (req, reply) => {
    const parsed = seenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid source" });
    libraryCheck.summarySeen(parsed.data.sourceId);
    return libraryCheck.state();
  });

  app.post("/api/library/check/summary/opened", async (req, reply) => {
    const parsed = seenBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid source" });
    libraryCheck.summaryOpened(parsed.data.sourceId);
    return { ok: true };
  });

  app.post("/api/library/check/add-all", async (_req, reply) => {
    void libraryCheck.addAll().catch((e) => console.error(`library check: add all failed — ${e}`));
    return reply.code(202).send({ ok: true });
  });

  // Take back one fix's Shelf-side corrections. Answers at once: the undo syncs.
  app.post("/api/library/check/undo", async (req, reply) => {
    const parsed = undoBody.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: "invalid undo" });
    if (!libraryCheck.state().corrections.some((c) => c.id === parsed.data.id)) return reply.code(404).send({ error: "no such correction" });
    void libraryCheck.undoCorrection(parsed.data.id).catch((e) => console.error(`library check: undo failed — ${e}`));
    return reply.code(202).send({ ok: true });
  });
}
