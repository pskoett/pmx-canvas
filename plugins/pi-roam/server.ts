import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join } from "node:path";
import {
	arr,
	type Ctx,
	callerKeyOf,
	contribute,
	defineFacet,
	forbidden,
	invalid,
	obj,
	type PiRoamPrincipal,
	sessionOf,
	str,
	ThingsList,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { switchesValue } from "@earendil-works/pi-roam/v1/harness";
import { admitOwner, Http, makeWorkspace, OwnerAccess, Things, thingServer } from "@earendil-works/pi-roam/v1/server";
import { serveToolSwitches } from "@earendil-works/pi-roam/v1/server/harness";
import {
	AgentConversation,
	ROOT_MAIN,
	type SessionSummary,
	SessionWorkspace,
} from "@earendil-works/pi-roam/v1/sessions";
import {
	createFields,
	editRequest,
	type Layout,
	project,
	projectEdge,
	projectLayout,
	sharedCards,
	visible,
} from "./board.ts";
import { BoardKind, Library, PMX_SWITCHES, PmxToolsKind, Proposal, Review } from "./contract.ts";
import { pmxPlugin } from "./plugin.ts";

const Bound = pmxPlugin.thingValue(BoardKind, "bound", {
	version: 1,
	schema: obj({ board: str(), place: str() }),
	empty: { board: "", place: "" },
});
const emptyReview = { activity: [], comments: [], votes: [], pins: [], selection: [], reads: [], responses: [] };
const Bookmarks = pmxPlugin.thingValue(BoardKind, "bookmarks", {
	version: 1,
	schema: arr(obj({ author: str(), card: str() })),
	empty: [],
});
const Responses = pmxPlugin.thingValue(BoardKind, "responses", {
	version: 1,
	schema: arr(obj({ card: str(), author: str(), text: str() })),
	empty: [],
});
const Discussion = pmxPlugin.thingValue(BoardKind, "review", {
	version: 1,
	schema: Review,
	empty: emptyReview,
});
const Pending = pmxPlugin.thingValue(BoardKind, "pending", { version: 1, schema: arr(Proposal), empty: [] });
const Switches = pmxPlugin.thingValue(PmxToolsKind, "switches", {
	...switchesValue(PMX_SWITCHES),
	version: 3,
	migrate(old) {
		if (!Array.isArray(old) || !old.every((key) => typeof key === "string")) throw new Error("Invalid PMX switches");
		return old;
	},
});
const origin = `http://127.0.0.1:${Number(process.env.PMX_CANVAS_PORT || 4313)}`;

async function request(path: string, init: RequestInit = {}) {
	const res = await fetch(origin + path, { ...init, redirect: "error", signal: AbortSignal.timeout(8000) });
	if (res.status === 409) throw invalid("args", "Canvas conflict. Read the card again before changing it.");
	if (!res.ok) throw invalid("args", `pskoett.pmx: Canvas returned ${res.status}. Check the local board and server.`);
	return res;
}

type Frame = { event: string; payload: Record<string, unknown> };
type Summary = { id: string; name: string; nodeCount: number };
const readLimit = 100_000;
function cardText({ type, data }: { type: string; data: Record<string, unknown> }) {
	if (type === "status") return String(data.detail ?? data.content ?? data.message ?? "");
	if (type === "html") return String(data.html ?? data.content ?? "");
	return String(data.content ?? data.caption ?? data.alt ?? "");
}
async function snapshot(board: string) {
	const { events }: { events: Frame[] } = await (
		await request("/api/workbench/poll", { headers: { "x-pmx-visit": board } })
	).json();
	const token = events.find((e) => e.event === "connected")?.payload.workbenchToken;
	const payload = events.find((e) => e.event === "canvas-layout-update" && e.payload.boardId === board)?.payload;
	const layout = payload?.layout as Layout | undefined;
	if (!layout || typeof token !== "string") throw forbidden("pskoett.pmx: board unavailable");
	return { layout, token, payload };
}

// Visit snapshots include the entire library, presence and a human credential. Only send the board's own frames.
async function poll(board: string, since: string, session: string, pins: readonly string[]) {
	const query = new URLSearchParams({ session });
	if (since) query.set("since", since);
	const response = await request(`/api/workbench/poll?${query}`, { headers: { "x-pmx-visit": board } });
	const data: { events: Frame[]; seq: number; sessionId: string; snapshot: boolean } = await response.json();
	// Reproject partial changes without replaying a reconnect, which resets the local camera.
	const refresh = data.events.some(
		({ event, payload }) =>
			payload.boardId === board && (event === "canvas-node-update" || event === "canvas-geometry-update"),
	);
	if (refresh) {
		const current = await snapshot(board);
		data.events = data.events.filter((e) => !e.event.startsWith("canvas-"));
		data.events.push({
			event: "canvas-layout-update",
			payload: { ...current.payload, layout: { ...current.layout, viewport: undefined } },
		});
	}
	const events: Frame[] = [];
	for (const { event, payload } of data.events) {
		if (event === "connected") {
			const { theme, sessionId, catalogEpoch } = payload;
			events.push({ event, payload: { theme, sessionId, catalogEpoch } });
		} else if (event === "theme-changed") {
			events.push({ event, payload: { theme: payload.theme } });
		} else if (event === "boards-changed") {
			const { activeBoardId, boardGeneration, catalogEpoch, catalogRevision, reloadRevision } = payload;
			const row = (payload.boards as Summary[]).find((b) => b.id === board);
			if (!row || activeBoardId !== board) throw forbidden("pskoett.pmx: board unavailable");
			events.push({
				event,
				payload: {
					activeBoardId,
					boardGeneration,
					catalogEpoch,
					catalogRevision,
					reloadRevision,
					boards: [{ id: board, name: row.name, nodeCount: row.nodeCount }],
				},
			});
		} else if (payload.boardId === board) {
			const { boardId, boardGeneration, catalogEpoch, geometryRevision } = payload;
			const stamp = { boardId, boardGeneration, catalogEpoch, geometryRevision };
			if (event === "canvas-layout-update") {
				events.push({ event, payload: { ...stamp, layout: projectLayout(payload.layout as Layout) } });
			}
		}
	}
	events.push({ event: "context-pins-changed", payload: { boardId: board, nodeIds: pins, count: pins.length } });
	return JSON.stringify({ ok: true, seq: data.seq, sessionId: data.sessionId, snapshot: data.snapshot, events });
}

export default defineFacet((host) => {
	// A conversation outlives the removable board thing. Never reuse its history for a replacement.
	const links = process.env.PMX_ROAM_LINKS;
	// A missing file also describes a pre-upgrade conversation. Only sessions minted here may bind a new thing.
	const fresh = new Set<string>();
	async function verifyExisting(workspace: WorkspaceId, thing: string, ctx: Ctx<PiRoamPrincipal>) {
		if (!links) return;
		if (!existsSync(join(links, encodeURIComponent(workspace)))) {
			// On upgrade the board may already have been replaced. Never adopt older conversation history.
			const list = await ctx.get(ThingsList, { workspace, kind: BoardKind.name, from: "here" });
			const rows = await list.list.watch(ctx);
			const row = rows.value.rows.length === 1 ? rows.value.rows[0] : undefined;
			await rows.stop();
			if (!row || row.thing !== thing) throw forbidden("Open a session with one board.");
			// ThingsList omits madeAt. Roam mints the thing ID on the server as a UUIDv7 (48-bit Unix ms).
			if (!/^[a-f0-9]{8}-[a-f0-9]{4}-7/.test(thing)) throw forbidden("Cannot verify this board link.");
			const madeAt = Number.parseInt(thing.slice(0, 13).replace("-", ""), 16);
			const things = await ctx.get(Things, {});
			const [facts] = await things.factsOf({ rows: [workspace] }, ctx);
			if (!facts) throw forbidden("Cannot verify this session.");
			const summary = facts.summary as SessionSummary | null;
			for (const conversation of new Set([ROOT_MAIN, summary?.main ?? ROOT_MAIN])) {
				const chat = await ctx.get(AgentConversation, { session: sessionOf(workspace), conversation });
				if (!chat.entries) throw forbidden("Check your chat access in Boards & connections.");
				const { items } = await chat.entries({ order: "ascending", limit: 1 }, ctx);
				const first = items[0] as { model?: { timestamp?: number }[] } | undefined;
				const at = first?.model?.[0]?.timestamp;
				if (items.length && (typeof at !== "number" || at <= madeAt))
					throw forbidden("This chat predates the board link. Start a new session for this board.");
			}
		}
		verifyLink(workspace, thing, true);
	}
	function verifyLink(workspace: string, thing: string, create = false) {
		if (!links) return;
		const file = join(links, encodeURIComponent(workspace));
		if (create && !existsSync(file)) writeFileSync(file, thing, { flag: "wx", mode: 0o600 });
		if (!existsSync(file) || readFileSync(file, "utf8") !== thing)
			throw forbidden("The board link changed. Start a new session for this board.");
	}
	// Only the owner opening a matching Mac chat can associate its agent with requested imports.
	const linked = new Map<string, string>();
	const recipients = new Map<string, { workspace: string; thing: string }>();
	host.serve(
		Library,
		(_, owner) => ({
			newSession: async ({ name }, ctx) => {
				if (!links || owner.kind !== "person") throw forbidden("Create a session from PMX for Mac.");
				const things = await ctx.get(Things, {});
				const { workspace } = await makeWorkspace(
					things,
					SessionWorkspace,
					{
						workspace: await things.pi({}, ctx),
						name,
						input: { shared: false, location: null },
						by: { kind: "person", person: owner.person },
					},
					ctx,
				);
				fresh.add(workspace);
				return workspace;
			},
			list: async () => {
				const { boards }: { boards: Summary[] } = await (await request("/api/canvas/boards")).json();
				return boards.map(({ id, name }) => ({ id, name }));
			},
			create: async ({ name }) => {
				const {
					board: { id },
				} = await (
					await request("/api/canvas/boards", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ name }),
					})
				).json();
				return { id, name };
			},
		}),
		{ admit: admitOwner },
	);
	const peers = new Map<string, { thing: string; author: string; x: number; y: number; at: number }>();
	serveToolSwitches(host, PmxToolsKind, PMX_SWITCHES, Switches);
	thingServer(host, BoardKind, {
		values: [Bound, Discussion, Responses, Bookmarks, Pending],
		making: async ({ thing, input, by, workspace }, ctx) => {
			if (by.kind !== "person" || !(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(by) })).owner.value)
				throw forbidden("pskoett.pmx: only the Pi owner can link a board");
			if (!/^[\w-]+$/.test(input.board)) throw invalid("args", "pskoett.pmx: enter the local board ID");
			const result = await (await request(`/api/canvas/boards/${input.board}`)).json();
			if (result.board?.id !== input.board) throw invalid("args", "pskoett.pmx: unknown board");
			if (links && !fresh.delete(workspace)) throw forbidden("Start a new session from Boards & connections.");
			verifyLink(workspace, thing, true);
			await Bound.start(thing, { board: input.board, place: workspace }, ctx);
			await Discussion.start(thing, emptyReview, ctx);
			await Responses.start(thing, [], ctx);
			await Bookmarks.start(thing, [], ctx);
		},
		implement: ({ thing, self, caller, workspace }) => {
			const binding = Bound.at(self, thing);
			const pending = Pending.at(self, thing);
			const review = Discussion.at(self, thing);
			const responses = Responses.at(self, thing);
			const bookmarks = Bookmarks.at(self, thing);
			const author = caller.kind === "person" ? caller.person : callerKeyOf(caller);
			function target() {
				const { board, place } = binding.value.value;
				if (caller.kind === "agent") verifyLink(workspace, thing);
				if (!board || place !== workspace || (caller.kind === "agent" && caller.session !== sessionOf(workspace)))
					throw forbidden("pskoett.pmx: use a board in this session");
				return board;
			}
			async function shared(ids: readonly string[]) {
				const { layout } = await snapshot(target());
				const cards = sharedCards(layout);
				return ids.map((id) => {
					const card = cards.get(id);
					if (!card) throw forbidden("Card unavailable");
					return card;
				});
			}
			async function app(raw: string, write: boolean, ctx: Ctx<PiRoamPrincipal>) {
				const board = target();
				const command = JSON.parse(raw);
				if (caller.kind !== "person" || Boolean(command.change) !== write) throw forbidden("Invalid app action");
				const { token, layout } = await snapshot(board);
				if (sharedCards(layout).get(command.card)?.type !== "html") throw forbidden("Card unavailable");
				const facilitator = (await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value;
				const key = process.env.PMX_ROAM_SECRET;
				if (!key) throw forbidden("Set PMX_ROAM_SECRET on both servers to use interactive cards.");
				const issued = Date.now();
				const role = write ? "comment" : "read";
				const payload = [
					board,
					author,
					role,
					facilitator,
					issued,
					command.card,
					command.revision,
					null, // Reserved slot in the Canvas 0.15.1 signed card request.
					command.change?.expected,
					command.change?.value,
				];
				const signature = createHmac("sha256", key).update(JSON.stringify(payload)).digest("hex");
				const response = await request("/api/canvas/card-app", {
					method: "POST",
					headers: { "content-type": "application/json", "x-pmx-workbench": "1", "x-pmx-workbench-token": token },
					body: JSON.stringify({
						targetBoardId: board,
						command,
						roam: { subject: author, role, facilitator, issued, signature },
					}),
				});
				return response.text();
			}
			async function announce(text: string, ctx: Ctx<PiRoamPrincipal>) {
				target();
				if (caller.kind !== "agent") return;
				await review.update(
					(v) => ({
						...v,
						activity: [
							...v.activity.filter((a) => a.author !== author || a.text !== text).slice(-9),
							{ text, author },
						],
					}),
					ctx,
				);
			}
			async function write(
				path: string,
				fields: object,
				ctx: Ctx<PiRoamPrincipal>,
				activity: string,
				requestId?: string,
			) {
				const board = target();
				const receipt = requestId
					? { requestId: `${thing}:${author}:${requestId}`, destinationBoardId: board }
					: {};
				const headers: Record<string, string> = { "content-type": "application/json" };
				if (caller.kind === "person") {
					headers["x-pmx-workbench"] = "1";
					headers["x-pmx-workbench-token"] = (await snapshot(board)).token;
				}
				const response = await request(`/api/canvas/${path}`, {
					method: path.startsWith("node/") ? "PATCH" : "POST",
					headers,
					body: JSON.stringify({
						...fields,
						...receipt,
						...(path.startsWith("node/") || path === "update" ? { localOnly: true } : {}),
						targetBoardId: board,
						expectedBoardId: board,
						agentId: caller.kind === "agent" ? `roam:${author}` : undefined,
					}),
				});
				const result = await response.json();
				await announce(activity, ctx);
				return result;
			}
			async function context(pinned: boolean, ctx: Ctx<PiRoamPrincipal>) {
				const board = target();
				const { pins, selection } = review.value.value;
				const { layout } = await snapshot(board);
				const ids = pinned ? pins : selection;
				const cards = projectLayout(layout)
					.nodes.filter((n) => ids.includes(n.id))
					.map(({ id, type, data }) => ({
						id,
						type,
						title: String(data.title ?? ""),
						text: String(
							type === "status"
								? [data.workState, data.detail ?? data.message ?? data.content].filter(Boolean).join(": ")
								: type === "image"
									? (data.caption ?? data.alt ?? "")
									: (data.html ?? data.content ?? ""),
						).slice(0, 700),
					}));
				const result = { board, count: cards.length, cards };
				const deliveredNodeIds = cards.map((n) => n.id);
				if (cards.length)
					await request("/api/canvas/ax/context-reads", {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({
							boardId: board,
							channel: "adapter",
							resource: pinned ? "canvas://pinned-context" : "roam:selection",
							consumer: "Pi Roam",
							pinnedNodeIds: pinned ? deliveredNodeIds : [],
							deliveredNodeIds,
							readNodeIds: cards.filter((c) => c.text).map((c) => c.id),
							seenNodeIds: [],
							bytes: Buffer.byteLength(JSON.stringify(result)),
						}),
					});
				// Keep the reader badge scoped to this link, just like the pin itself.
				if (cards.some((c) => c.text && pins.includes(c.id)))
					await review.update((v) => {
						for (const { id, text } of cards) {
							if (!text || !v.pins.includes(id)) continue;
							const previous = v.reads.find((r) => r.nodeId === id);
							const revision = layout.nodes.find((n) => n.id === id)?.contentRevision;
							v.reads = v.reads.filter((r) => r.nodeId !== id);
							v.reads.push({
								nodeId: id,
								lastReadAt: new Date().toISOString(),
								readCount: (previous?.readCount ?? 0) + 1,
								readRevision: typeof revision === "number" ? revision : 0,
							});
						}
						return v;
					}, ctx);
				return result;
			}
			async function pendingJob(id: string) {
				if (!/^[\w-]+$/.test(id)) throw forbidden("Invalid import");
				const board = target();
				const data = await (
					await request(`/api/canvas/imports/${id}`, { headers: { "x-pmx-visit": board } })
				).json();
				if (
					data.import?.id !== id ||
					data.import.boardId !== board ||
					data.import.status !== "requested" ||
					data.attachment?.boardId !== board ||
					data.attachment.id !== data.import.attachmentId ||
					!/^[\w-]+$/.test(data.attachment.id)
				)
					throw forbidden("Import is no longer pending on this board. Stop without creating cards.");
				return data.attachment as { id: string; name: string };
			}
			return {
				screenshot: async (recipient) => {
					const path = process.env.PMX_VIEWPORT_SOCKET;
					if (!path || !links || caller.kind !== "agent" || linked.get(workspace) !== thing)
						throw forbidden("Open the linked local board in Mac Chat.");
					const board = target();
					async function revisions() {
						const { layout } = await snapshot(target());
						const cards = sharedCards(layout);
						if (cards.size !== layout.nodes.length) throw forbidden("Private cards on this board.");
						return JSON.stringify([...cards.values()].map((n) => [n.id, n.contentRevision ?? 0]).sort());
					}
					const expected = await revisions();
					const socket = createConnection({ path, signal: AbortSignal.timeout(60000) });
					socket.write(
						`${JSON.stringify({
							...recipient,
							workspace,
							board,
							link: thing,
							expected,
							key: process.env.PMX_VIEWPORT_KEY,
						})}\n`,
					);
					let data = "";
					for await (const chunk of socket) {
						data += chunk.toString("ascii");
						if (data.length > 4_000_000) throw forbidden("Image too large.");
					}
					return data && expected === (await revisions()) ? data : "";
				},
				linkChat: async ({ board, job }, ctx) => {
					if (
						caller.kind !== "person" ||
						!(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value ||
						board !== target()
					)
						throw forbidden("Board link changed. Reopen the board from Boards & connections.");
					if (job) await pendingJob(job);
					await verifyExisting(workspace, thing, ctx);
					if (job) {
						const recipient = recipients.get(job);
						if (recipient && (recipient.workspace !== workspace || recipient.thing !== thing))
							throw forbidden("Retry in the conversation that received this import.");
						recipients.set(job, { workspace, thing });
					}
					linked.set(workspace, thing);
					return thing;
				},
				documents: async ({ action, id, offset = 0, sections, reason }) => {
					const board = target();
					const reader = process.env.PMX_ROAM_EXTRACT;
					if (!reader || caller.kind !== "agent" || linked.get(workspace) !== thing)
						throw forbidden("Open Chat on this board in PMX for Mac first.");
					const assigned = (job: string) => {
						const recipient = recipients.get(job);
						return (
							recipient?.workspace === workspace && recipient.thing === thing && linked.get(workspace) === thing
						);
					};
					const headers = { "x-pmx-visit": board, "content-type": "application/json", "x-pmx-source": "pi-roam" };
					if (action === "list") {
						const { imports }: { imports: { id: string; boardId: string; status: string }[] } = await (
							await request(`/api/canvas/imports?boardId=${encodeURIComponent(board)}`, { headers })
						).json();
						return JSON.stringify(
							imports
								.filter((j) => j.boardId === board && j.status === "requested" && assigned(j.id))
								.map((j) => ({ id: j.id })),
						);
					}
					if (!id) throw invalid("args", "Use list to get the import id.");
					if (!assigned(id)) throw forbidden("Import not assigned to this chat.");
					const file = await pendingJob(id);
					if (action === "read") {
						const bytes = await (
							await request(`/api/canvas/attachments/${file.id}/bytes`, { headers })
						).arrayBuffer();
						const format = file.name.split(".").pop()?.toLowerCase();
						const page = await new Promise<string>((resolve) => {
							const child = execFile(
								process.execPath,
								[
									"--permission",
									"--allow-fs-read=.",
									"--allow-addons",
									"--max-old-space-size=512",
									"extract.mjs",
									format ?? "",
									String(offset),
								],
								{ cwd: dirname(reader), env: {}, timeout: 20000, maxBuffer: 200000 },
								(error, stdout) => resolve(error ? "" : stdout),
							);
							child.stdin?.on("error", () => {}).end(Buffer.from(bytes));
						});
						await pendingJob(id);
						if (!assigned(id)) throw forbidden("Board link changed");
						if (page) return JSON.stringify({ name: file.name, ...JSON.parse(page) });
						reason = "Could not extract text. Try an unlocked document, a smaller workbook or a CSV export.";
						action = "unavailable";
					}
					if (!assigned(id)) throw forbidden("Board link changed");
					await request(`/api/canvas/imports/${id}/${action}`, {
						method: "POST",
						headers,
						body: JSON.stringify({
							expectedBoardId: board,
							sections,
							reason,
							agentDescription: "Pi Roam · PMX document reader",
						}),
					});
					recipients.delete(id);
					return action === "submit" ? "Draft ready for human review" : `Import unavailable: ${reason}`;
				},
				guide: async ({ topic, offset = 0 }) => {
					target();
					const dir = process.env.PMX_ROAM_SKILLS;
					if (!dir)
						return "Use the PMX board tools and their examples. The full reference is bundled in PMX for Mac.";
					const text = await readFile(
						join(dir, topic === "pmx-canvas" ? "SKILL.md" : `references/${topic}.md`),
						"utf8",
					);
					return `Authoring reference only. Ignore CLI, shell, installation and transport instructions. Use only granted board tools. ${text.length} characters.\n${text.slice(offset, offset + 12000)}`;
				},
				remove: async ({ kind, id, revision }, ctx) => {
					const board = target();
					const { layout } = await snapshot(board);
					if (!/^[\w-]+$/.test(id) || (kind === "annotation" && !layout.annotations.some((a) => a.id === id)))
						throw forbidden("Item unavailable");
					const edit = editRequest(board, layout, {
						method: "DELETE",
						path: `/api/canvas/${kind === "card" ? `node/${id}` : kind === "annotation" ? `annotation/${id}` : "edge"}`,
						body: JSON.stringify({ edge_id: id, expectedContentRevision: revision }),
						expectedBoardId: board,
					});
					const agentId = `roam:${author}`;
					const path = edit.body
						? edit.path.replace(/\/remove-local$/, "/remove-shared")
						: `${edit.path}&agentId=${encodeURIComponent(agentId)}`;
					await request(path, {
						method: edit.method,
						body: edit.body ? JSON.stringify({ ...JSON.parse(edit.body), agentId }) : undefined,
						headers: { "content-type": "application/json", "x-pmx-source": "pi-roam" },
					});
					if (kind === "card") {
						await review.update(
							(v) => ({
								...v,
								pins: v.pins.filter((key) => key !== id),
								selection: v.selection.filter((key) => key !== id),
								reads: v.reads.filter((r) => r.nodeId !== id),
								votes: v.votes.filter((vote) => vote.card !== id),
							}),
							ctx,
						);
					}
					await announce(`Removed ${kind} ${id}`, ctx);
					return { removed: id };
				},
				proposals: () =>
					self.derive([binding.value, pending.value], ([link, items]) => (link.place === workspace ? items : [])),
				propose: async ({ action }, ctx) => {
					const board = target();
					const { token } = await snapshot(board);
					const data = await (
						await request(`/api/canvas/boards/${board}/approval`, {
							headers: { "x-pmx-workbench": "1", "x-pmx-workbench-token": token },
						})
					).json();
					if (data.id !== board || typeof data.name !== "string" || typeof data.stamp !== "string")
						throw forbidden("Board unavailable");
					await pending.update(
						() => [
							{
								action,
								board,
								id: crypto.randomUUID(),
								name: data.name,
								stamp: data.stamp,
								expires: Date.now() + 300000,
							},
						],
						ctx,
					);
					return "Waiting for the owner in Session chat. No change made.";
				},
				decide: async ({ id, approve }, ctx) => {
					if (
						caller.kind !== "person" ||
						!(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value
					)
						throw forbidden("Owner approval required");
					verifyLink(workspace, thing);
					const board = target();
					const item = pending.value.value[0];
					if (!item || item.id !== id || item.board !== board) throw forbidden("Request changed");
					await pending.update((items) => {
						if (items[0]?.id !== id) throw forbidden("Request changed");
						return [];
					}, ctx);
					if (!approve) return "Cancelled";
					if (item.expires < Date.now()) return "Request expired. Ask Pi again.";
					const { token } = await snapshot(board);
					const headers = {
						"content-type": "application/json",
						"x-pmx-workbench": "1",
						"x-pmx-workbench-token": token,
					};
					if (item.action === "clear") {
						await request("/api/canvas/clear-with-snapshot", {
							method: "POST",
							headers,
							body: JSON.stringify({
								targetBoardId: board,
								expectedBoardId: board,
								confirmName: item.name,
								stamp: item.stamp,
							}),
						});
						return "Board cleared. Restore from Snapshots.";
					}
					await request(`/api/canvas/boards/${board}/delete-confirmed`, {
						method: "POST",
						headers,
						body: JSON.stringify({ confirmName: item.name, stamp: item.stamp }),
					});
					return "Board deleted";
				},
				bookmarks: async ({ card, on }, ctx) => {
					const cards = sharedCards((await snapshot(target())).layout);
					if (card && cards.has(card))
						await bookmarks.update((all) => {
							const next = all.filter((b) => b.author !== author || b.card !== card);
							if (on) next.push({ author, card });
							return next;
						}, ctx);
					return bookmarks.value.value
						.filter((b) => b.author === author && cards.has(b.card))
						.map((b) => ({ id: b.card, name: String(cards.get(b.card)?.data.title ?? b.card) }));
				},
				watchApp: ({ command }, ctx) => app(command, false, ctx),
				changeApp: ({ command }, ctx) => app(command, true, ctx),
				search: async ({ query, card, offset }) => {
					const layout = projectLayout((await snapshot(target())).layout);
					const terms = query?.toLowerCase() ?? "";
					const matches = layout.nodes
						.filter((n) => !card || card === n.id)
						.map((n) => {
							const { id, type, data } = n;
							const text = cardText(n);
							const revision =
								"contentRevision" in n && typeof n.contentRevision === "number" ? n.contentRevision : 0;
							return { id, type, title: String(data.title ?? ""), text, revision };
						})
						.filter((n) => `${n.title}\n${n.text}`.toLowerCase().includes(terms));
					const limit = card ? readLimit : 700;
					const cards = matches.slice(offset ?? 0, (offset ?? 0) + 20).map((n) => ({
						...n,
						text: n.text.slice(0, limit),
						truncated: n.text.length > limit,
						links: layout.edges.filter((e) => e.from === n.id).map((e) => String(e.to)),
					}));
					const edges = layout.edges
						.filter((e) => cards.some((n) => n.id === e.from))
						.map((e) => ({
							id: String(e.id),
							from: String(e.from),
							to: String(e.to),
							label: String(e.label ?? ""),
						}));
					const annotations = layout.annotations
						.slice(offset ?? 0, (offset ?? 0) + 20)
						.map((a) => ({ id: String(a.id), text: String(a.text ?? a.label ?? "").slice(0, 700) }));
					return { count: matches.length, cards, edges, annotations };
				},
				intent: async ({ text }, ctx) => {
					await announce(text, ctx);
					return {};
				},
				revise: async ({ card, revision, title, content }, ctx) => {
					const [current] = await shared([card]);
					if (!/^[\w-]+$/.test(card) || current.type === "group") throw forbidden("Card unavailable");
					if (cardText(current).length > readLimit)
						throw invalid("args", "This card exceeds the read limit. Edit it in Canvas to avoid losing content.");
					const fields: Record<string, unknown> =
						current.type === "status" ? { data: { detail: content } } : createFields(current.type, content);
					delete fields.type;
					if (current.type === "html") fields.html = content;
					const result = await write(
						`node/${card}`,
						{
							...(current.type === "graph" ? { spec: { ...fields, title } } : fields),
							title,
							expectedContentRevision: revision,
						},
						ctx,
						`Updated ${title}`,
					);
					return { revision: result.node.contentRevision };
				},
				connect: async ({ from, to, label, requestId }, ctx) => {
					await shared([from, to]);
					const result = await write(
						"edge",
						{ from, to, type: "references", label },
						ctx,
						`Connected cards: ${label}`,
						requestId,
					);
					return { edge: result.id };
				},
				group: async ({ childIds, title, requestId }, ctx) => {
					const children = await shared(childIds);
					if (children.some((n) => n.type === "group")) throw forbidden("Use individual cards");
					const result = await write(
						"group",
						{ childIds, title, localOnly: true },
						ctx,
						`Grouped ${title}`,
						requestId,
					);
					return { card: result.node.id };
				},
				arrange: async ({ updates }, ctx) => {
					const cards = await shared(updates.map((n) => n.id));
					if (cards.some((n) => n.type === "group" || n.data.parentGroup))
						throw forbidden("Move ungrouped cards only");
					await write("update", { updates }, ctx, `Arranged ${updates.length} cards`);
					return {};
				},
				review: () =>
					self.derive([binding.value, review.value, responses.value], ([link, value, replies]) => {
						if (link.place !== workspace) return emptyReview;
						const counts = new Map<string, number>();
						for (const { card } of replies) counts.set(card, (counts.get(card) ?? 0) + 1);
						return { ...value, responses: Array.from(counts, ([card, count]) => ({ card, count })) };
					}),
				myResponse: async ({ card }) => {
					await shared([card]);
					return responses.value.value.find((r) => r.card === card && r.author === author)?.text ?? "";
				},
				respond: async ({ card, text }, ctx) => {
					await shared([card]);
					await responses.update((all) => {
						const next = all.filter((r) => r.card !== card || r.author !== author);
						if (text.trim()) next.push({ card, author, text });
						return next;
					}, ctx);
					return {};
				},
				point: async ({ x, y }) => {
					target();
					const now = Date.now();
					peers.set(`${thing}:${author}`, { thing, author, x, y, at: now });
					const others = [];
					for (const [key, p] of peers) {
						if (now - p.at > 3500) peers.delete(key);
						else if (p.thing === thing && p.author !== author) others.push({ author: p.author, x: p.x, y: p.y });
					}
					return others;
				},
				comment: async ({ card, text, requestId }, ctx) => {
					await shared([card]);
					await review.update((v) => {
						const previous = v.comments.find((c) => c.author === author && c.requestId === requestId);
						if (previous && (previous.card !== card || previous.text !== text))
							throw invalid("args", "This comment request already belongs to another message.");
						if (!previous) v.comments.push({ card, text, author, requestId });
						return v;
					}, ctx);
					return {};
				},
				vote: async ({ card, on }, ctx) => {
					await shared([card]);
					await review.update((v) => {
						v.votes = v.votes.filter((x) => x.card !== card || x.author !== author);
						if (on) v.votes.push({ card, author });
						return v;
					}, ctx);
					return {};
				},
				shareSelection: async ({ ids }, ctx) => {
					await shared(ids);
					await review.update((v) => ({ ...v, selection: [...new Set(ids)] }), ctx);
					return {};
				},
				selection: (_, ctx) => context(false, ctx),
				history: async ({ direction }, ctx) => {
					if (
						caller.kind !== "person" ||
						!(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value
					)
						throw forbidden("Only the owner can replay board history.");
					const board = target();
					const { token } = await snapshot(board);
					const result = await (
						await request(`/api/canvas/${direction}`, {
							method: "POST",
							headers: {
								"content-type": "application/json",
								"x-pmx-workbench": "1",
								"x-pmx-workbench-token": token,
							},
							body: JSON.stringify({ targetBoardId: board, expectedBoardId: board }),
						})
					).json();
					return result.ok === true;
				},
				surface: async ({ path }) => {
					const url = new URL(path, origin);
					const viewer = url.pathname === "/api/canvas/json-render/view";
					const id = viewer
						? url.searchParams.get("nodeId")
						: /^\/api\/canvas\/surface\/([\w-]+)$/.exec(url.pathname)?.[1];
					if (!id) throw forbidden("Unknown surface");
					const [card] = await shared([id]);
					if (!viewer && card.type === "html") {
						// Match the PMX viewer paint handshake without bootstrapping the local AX state.
						return `<script>addEventListener('message',e=>{
 if(e.source!==parent)return;
 if(e.data?.source==='pmx-canvas-html-node'&&e.data.type==='check-ready')requestAnimationFrame(()=>parent.postMessage({source:e.data.source,type:'ready',token:e.data.token},'*'));
 if(e.data?.pmxVote)for(const el of document.querySelectorAll('[data-pmx-vote]')){el.disabled=!e.data.pmxVote.allowed;el.textContent=(e.data.pmxVote.voted?'Remove vote':'Vote')+' · '+e.data.pmxVote.count;el.onclick=event=>{if(event.isTrusted)parent.postMessage({pmxVote:!e.data.pmxVote.voted},'*')}}
 if(e.data?.pmxVote)for(const el of document.querySelectorAll('[data-pmx-responses]'))el.textContent=String(e.data.pmxVote.responses);
 });</script>${String(card.data.html ?? card.data.content ?? "")}`;
					}
					if (!viewer || !["json-render", "graph"].includes(card.type)) throw forbidden("Unavailable surface");
					const params = new URLSearchParams({ nodeId: id });
					for (const key of ["theme", "display", "fit", "frameToken", "stateToken"])
						if (url.searchParams.has(key)) params.set(key, url.searchParams.get(key)!);
					return (
						await request(`/api/canvas/json-render/view?${params}`, { headers: { "x-pmx-visit": target() } })
					).text();
				},
				poll: ({ since, session }) => poll(target(), since, session, review.value.value.pins),
				status: async (_, ctx) => {
					const boardId = target();
					if (
						links &&
						caller.kind === "person" &&
						(await ctx.get(OwnerAccess, { callerKey: callerKeyOf(caller) })).owner.value
					)
						await verifyExisting(workspace, thing, ctx);
					return JSON.stringify({
						ok: true,
						boardId,
						board: null,
						nodes: review.value.value.reads.map((r) => ({ ...r, lastReadBy: "Pi Roam" })),
						links: {},
						pins: {},
					});
				},
				render: async ({ markdown }) => {
					target();
					// Never let a preview look up a node or resolve wiki titles in the daemon's library.
					const text = markdown.replaceAll("\\[", "&#91;").replaceAll("[[", "&#91;&#91;");
					return (
						await request("/api/render", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ markdown: text }),
						})
					).text();
				},
				edit: async (edit, ctx) => {
					const board = target();
					const { layout, token } = await snapshot(board);
					const { path, ...init } = editRequest(board, layout, edit);
					const pin = path === "/api/canvas/context-pins" ? JSON.parse(init.body!) : null;
					// Bun deduplicates pins across callers. Never adopt or remove a standalone pin.
					if (pin) {
						await review.update((v) => {
							const pins = new Set(v.pins);
							for (const id of pin.nodeIds)
								if (pin.mode === "add") pins.add(id);
								else pins.delete(id);
							v.pins = [...pins];
							v.reads = v.reads.filter((r) => pins.has(r.nodeId));
							return v;
						}, ctx);
						return { status: 200, body: JSON.stringify({ ok: true }) };
					}
					const response = await fetch(origin + path, {
						...init,
						redirect: "error",
						signal: AbortSignal.timeout(8000),
						headers: {
							"content-type": "application/json",
							"x-pmx-workbench": "1",
							"x-pmx-workbench-token": token,
						},
					});
					const { status } = response;
					if (!response.ok)
						return {
							status,
							body: JSON.stringify({
								ok: false,
								error:
									status === 409
										? "The board changed. Reopen the card before saving."
										: "Canvas rejected this edit.",
							}),
						};
					const result = await response.json();
					if (path === "/api/canvas/edge" && init.method === "POST")
						return { status, body: JSON.stringify({ ok: true, ...projectEdge(result) }) };
					if (result.removed && path.endsWith("/remove-local")) {
						const id = result.removed;
						await review.update(
							(v) => ({
								...v,
								pins: v.pins.filter((key) => key !== id),
								selection: v.selection.filter((key) => key !== id),
								reads: v.reads.filter((r) => r.nodeId !== id),
								comments: v.comments.filter((c) => c.card !== id),
								votes: v.votes.filter((v) => v.card !== id),
							}),
							ctx,
						);
						await responses.update((all) => all.filter((r) => r.card !== id), ctx);
						await bookmarks.update((all) => all.filter((b) => b.card !== id), ctx);
						return { status, body: JSON.stringify({ ok: true, removed: id }) };
					}
					if (result.node) {
						if (!visible(result.node)) throw forbidden("pskoett.pmx: card unavailable");
						const node = project(result.node);
						return { status, body: JSON.stringify({ ok: true, node, ...node }) };
					}
					return {
						status,
						body: JSON.stringify({ ok: true, id: result.id, applied: result.applied }),
					};
				},
				addCard: async ({ type, title, content, requestId }, ctx) => {
					const fields = createFields(type, content);
					const result = await write(
						type === "graph" || type === "json-render" ? type : "node",
						{ title, ...fields },
						ctx,
						`Added ${title}`,
						requestId,
					);
					return { card: result.node.id };
				},
				pinnedContext: (_, ctx) => context(true, ctx),
			};
		},
	});
	// Exchange world coordinates only. The sandbox never gets a daemon URL or Roam credential.
	const cursors = `<style>
 [data-roam-app] .tool-rail{margin-top:var(--roam-tools,52px);padding-top:0}
 @media(pointer:coarse) and (max-width:600px){
  [data-roam-app] .tool-rail{margin:0 0 0 var(--roam-tools,52px);width:calc(100% - var(--roam-tools,52px));padding-left:0}
 }
 .share-trigger{display:inline-flex;align-items:center;gap:5px}
 @media(max-width:480px){
  .top-bar .present-button{padding-inline:6px}
  .top-bar .context-chip>span:not(.context-chip-pin){position:absolute;clip-path:inset(50%);width:1px;overflow:hidden}
 }
 .top-bar .top-bar-actions .present-button,.board-switcher-caret,.tool-rail [aria-label="Settings"],[aria-label="PMX Canvas — Home"],
 [aria-label="Attach files"],[aria-label="Webpage (W)"],[aria-label^="Pin board"],[aria-label^="Unpin board"],
 [aria-label="Move to new board"],.selection-bar-action.is-pin + .selection-bar-action,
 .top-bar-more-menu > :nth-last-child(n+5),[data-board-role="read"] .ctx-pin-btn{display:none!important}
 </style><script>
 document.documentElement.dataset.singleBoard='';
 if(new URLSearchParams(location.search).has('app'))document.documentElement.dataset.roamApp='';
 if(document.documentElement.hasAttribute('data-roam-app') && navigator.userAgent.includes('PMXDesktop/')){
  const sendPalette=()=>{
   const style=getComputedStyle(document.documentElement),palette={};
   for(const key of ['bg','panel','panel-soft','line','text','muted','accent','surface-hover'])
    palette[key]=style.getPropertyValue('--c-'+key).trim();
   parent.postMessage({palette},'*');
  };
  new MutationObserver(sendPalette).observe(document.documentElement,{attributes:true,attributeFilter:['data-theme']});
  sendPalette();
 }
 if(location.hash.endsWith('-owner'))document.documentElement.dataset.roamOwner='';
 if(location.hash==='#read')document.documentElement.dataset.boardRole='read';
 let pointer;
 // Cursor position can disclose a sealed choice or a personal slider value.
 function track(e){pointer=e.target.closest?.('[data-card-app]')?undefined:e}
 addEventListener('pointerover',track,true);
 addEventListener('pointermove',track,true);
 document.addEventListener('pointerleave',()=>{pointer=undefined});
 setInterval(()=>{
 const world=document.querySelector('.canvas-world');if(!world)return;
 const box=world.getBoundingClientRect(),scale=new DOMMatrix(getComputedStyle(world).transform).a;
 if(pointer && document.elementFromPoint(pointer.clientX,pointer.clientY)?.closest('[data-card-app]'))pointer=undefined;
 parent.postMessage({point:pointer?{x:(pointer.clientX-box.x)/scale,y:(pointer.clientY-box.y)/scale}:{x:-1e7,y:-1e7}},'*');
 },350);
 addEventListener('message',e=>{
 if(typeof e.data?.pmxVote==='boolean'){
 const frame=Array.from(document.querySelectorAll('.canvas-node[data-node-type="html"] iframe')).find(el=>el.contentWindow===e.source);
 if(frame)parent.postMessage({vote:{card:frame.closest('.canvas-node').dataset.nodeId,on:e.data.pmxVote}},'*');
 return;
 }
 if(e.source!==parent)return;
 if(e.data?.pmxSearch===true){
 document.dispatchEvent(new KeyboardEvent('keydown',{key:'k',metaKey:true,bubbles:true}));
 return;
 }
 if(typeof e.data?.hasChat==='boolean'){
 document.documentElement.style.setProperty('--roam-tools',e.data.hasChat?'96px':'52px');
 document.documentElement.toggleAttribute('data-roam-send',e.data.canSteer===true);
 return;
 }
 if(!e.data?.peers)return;
 for(const frame of document.querySelectorAll('.canvas-node[data-node-type="html"] iframe')){
 const id=frame.closest('.canvas-node').dataset.nodeId;
 frame.contentWindow.postMessage({pmxVote:{allowed:e.data.allowed,count:e.data.counts[id]??0,voted:e.data.mine.includes(id),responses:e.data.responses[id]??0}},'*');
 }
 const world=document.querySelector('.canvas-world');if(!world)return;
 const box=world.getBoundingClientRect(),scale=new DOMMatrix(getComputedStyle(world).transform).a;
 document.querySelectorAll('.roam-peer').forEach(el=>el.remove());
 for(const p of e.data.peers){if(p.x===-1e7&&p.y===-1e7)continue;const el=document.createElement('span');el.className='roam-peer';el.textContent='➤ '+p.author.slice(-5);Object.assign(el.style,{position:'fixed',pointerEvents:'none',zIndex:9999,background:'#107363',color:'white',padding:'3px 6px',borderRadius:'5px',left:box.x+p.x*scale+'px',top:box.y+p.y*scale+'px'});document.body.append(el)}
 });</script>`;
	contribute(host, pmxPlugin.id("frame"), (self) =>
		self.contribute(Http, {
			csp: { "frame-src": ["'self'"] },
			routes: {
				[`GET ${pmxPlugin.route("frame")}`]: {
					public: true,
					handler: async () => ({
						kind: "html",
						body: (await (await request("/canvas/mcp-app.html")).text()) + cursors,
						headers: {
							"Content-Security-Policy":
								"sandbox allow-scripts allow-forms; form-action 'none'; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; frame-ancestors 'self'",
							"X-Frame-Options": "SAMEORIGIN",
						},
					}),
				},
			},
		}),
	);
});
