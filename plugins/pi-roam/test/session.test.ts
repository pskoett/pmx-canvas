import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { BACKGROUND_CONTEXT as context, epochOf } from "@earendil-works/pi-roam/v1";
import { type ConversationKey, conversationKey } from "@earendil-works/pi-roam/v1/harness";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import { AgentConversation } from "@earendil-works/pi-roam/v1/sessions";
import {
	person as guest,
	owner,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	testHarness,
	testServer,
	thingsStore,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall, ROOT_CONVERSATION_ID } from "@earendil-works/pi-roam/v1/worker";
import { Expansion } from "@earendil-works/pi-roam/v1/worker/mentions";
import { createFields, editRequest, projectLayout } from "../board.ts";
import { BoardKind, CardMention } from "../contract.ts";

const source = fileURLToPath(new URL("../", import.meta.url));

const layout = {
	nodes: [
		{
			id: "pin",
			type: "markdown",
			data: { title: "Note", content: "Shared note", wikiLinks: [{ title: "private" }] },
		},
		{ id: "work", type: "status", data: { workState: "todo", detail: "Review draft" } },
		{ id: "mirror", type: "status", data: { title: "private", workItemBoardId: "beta", workItemId: "task" } },
		{
			id: "section",
			type: "markdown",
			data: { content: "private", source: { attachmentId: "upload" }, parentGroup: "doc" },
		},
		{ id: "doc", type: "group", data: { title: "private.pdf", children: ["section", "sibling"] } },
		{ id: "sibling", type: "markdown", data: { content: "local", parentGroup: "doc" } },
	],
	edges: [
		{ id: "local", from: "pin", to: "work" },
		{ id: "remote", from: "pin", to: "work", toBoardId: "beta" },
	],
	annotations: [],
	viewport: {},
	theme: "dark",
};

it("keeps local connections and work cards but not mirrors, remote edges or cached links", () => {
	const view = projectLayout(layout);
	assert.deepEqual(
		view.nodes.map((n) => n.id),
		["pin", "work"],
	);
	assert.deepEqual(
		view.edges.map((e) => e.id),
		["local"],
	);
	assert.doesNotMatch(JSON.stringify(view), /private/);
});

it("keeps fixed sizes, chart mappings and only a single safe departure from a local group", () => {
	const pie = { graphType: "pie", nameKey: "region", valueKey: "sales", data: [{ region: "West", sales: 7 }] };
	assert.deepEqual(createFields("graph", JSON.stringify({ ...pie, targetBoardId: "beta" })), pie);
	const grouped = {
		...layout,
		nodes: [
			...layout.nodes,
			{ id: "frame", type: "group", contentRevision: 5, data: { children: ["one", "two"], frameMode: "manual" } },
			{ id: "one", type: "markdown", data: { parentGroup: "frame", strictSize: true } },
			{ id: "two", type: "markdown", data: { parentGroup: "frame", userResized: true } },
		],
	};
	const view = projectLayout(grouped);
	assert.equal(view.nodes.find((n) => n.id === "one")?.data.strictSize, true);
	assert.equal(view.nodes.find((n) => n.id === "two")?.data.userResized, true);
	assert.equal(view.nodes.find((n) => n.id === "frame")?.data.frameMode, "manual");
	const patch = (id: string, body: object) =>
		JSON.parse(
			editRequest("alpha", grouped, {
				method: "PATCH",
				path: `/api/canvas/node/${id}`,
				body: JSON.stringify(body),
				expectedBoardId: "alpha",
			}).body!,
		);
	assert.deepEqual(patch("one", { data: { userResized: true } }).data, { userResized: true });
	assert.deepEqual(patch("frame", { children: ["two"], expectedContentRevision: 5 }).children, ["two"]);
	for (const children of [["pin"], ["mirror"], [], ["one", "one"]])
		assert.throws(() => patch("frame", { children, expectedContentRevision: 5 }));
	assert.throws(() => patch("frame", { children: ["two"], expectedContentRevision: 4 }));
});

it("rebuilds human edits from permitted fields and keeps delete guards on the bound board", () => {
	const edit = (method: string, path: string, body: object) =>
		editRequest("alpha", layout, {
			method,
			path: `/api/canvas/${path}`,
			body: JSON.stringify(body),
			expectedBoardId: "alpha",
		});
	assert.deepEqual(
		JSON.parse(
			edit("PATCH", "node/pin", {
				content: "new",
				pinned: false,
				expectedContentRevision: 7,
				data: { rendered: "untrusted", path: "secret" },
			}).body!,
		),
		{
			content: "new",
			expectedContentRevision: 7,
			data: {},
			localOnly: true,
			targetBoardId: "alpha",
			expectedBoardId: "alpha",
		},
	);
	assert.equal(
		edit("DELETE", "edge", { edge_id: "local" }).path,
		"/api/canvas/edge?targetBoardId=alpha&expectedBoardId=alpha&edge_id=local",
	);
	assert.throws(() => edit("PATCH", "node/pin", { content: ["[[private]]"] }));
	assert.throws(() => edit("DELETE", "node/work", {}));
	const deletion = edit("DELETE", "node/work?expectedContentRevision=7", {});
	assert.equal(deletion.path, "/api/canvas/node/work/remove-local");
	assert.equal(JSON.parse(deletion.body!).expectedContentRevision, 7);
	assert.throws(() => edit("DELETE", "node/mirror", {}));
	assert.throws(() => edit("POST", "group/ungroup", { groupId: "work" }));
	assert.throws(() => edit("POST", "boards/open", { id: "beta" }));
	assert.throws(() => edit("POST", "node", { type: "file", content: "secret" }));
	const jpeg = { type: "image", title: "drop.jpeg", content: "data:image/jpeg;base64,/9j/2Q==", x: 25, y: 80 };
	assert.deepEqual(JSON.parse(edit("POST", "node", { ...jpeg, boardId: "alpha" }).body!), {
		...jpeg,
		targetBoardId: "alpha",
		expectedBoardId: "alpha",
	});
	assert.throws(() => edit("POST", "node", { ...jpeg, boardId: "beta" }));
	assert.throws(() => edit("POST", "node", { ...jpeg, boardId: "alpha", content: "file:///private.jpg" }));
	assert.throws(() => edit("PATCH", "node/mirror", { title: "no" }));
	assert.throws(() => edit("POST", "edge", { from: "pin", to: "work", toBoardId: "beta" }));
	assert.throws(() => edit("POST", "update", { updates: [{ id: "pin" }, { id: "absent" }] }));
	assert.throws(() => edit("DELETE", "edge", { edge_id: "remote" }));
});

async function call(h: TestHarness, code: string) {
	h.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("ok")]),
	]);
	assert.equal((await h.ask("Run the board tool", context)).status, "done");
	return h.results().at(-1)!;
}

it("keeps both sessions on their original boards and rejects the other session's thing", async (t) => {
	// Only the local Canvas daemon is a fixture. Roam makes the bindings and runs both workers.
	const writes: string[] = [];
	const pinWrites: string[] = [];
	const key = randomUUID();
	const previous = process.env.PMX_ROAM_SECRET;
	process.env.PMX_ROAM_SECRET = key;
	t.after(() => {
		if (previous === undefined) delete process.env.PMX_ROAM_SECRET;
		else process.env.PMX_ROAM_SECRET = previous;
	});
	const daemon = createServer(async (req, res) => {
		const url = new URL(req.url!, "http://localhost");
		if (url.pathname === "/api/canvas/card-app") {
			let body = "";
			for await (const chunk of req) body += chunk;
			const { command, roam } = JSON.parse(body);
			// Canvas 0.15.1 expects the reserved slot even on a read.
			const role = command.change ? "comment" : "read";
			const payload = [
				"alpha",
				roam.subject,
				role,
				false,
				roam.issued,
				"scenario",
				3,
				null,
				command.change?.expected,
				command.change?.value,
			];
			const expected = createHmac("sha256", key).update(JSON.stringify(payload)).digest("hex");
			res.end(roam.signature === expected && roam.role === role ? "accepted" : "rejected");
		} else if (url.pathname === "/api/canvas/imports") {
			assert.equal(url.searchParams.get("boardId"), "alpha");
			res.end(
				JSON.stringify({
					imports: [
						{ id: "approved", boardId: "alpha", status: "requested" },
						{ id: "unassigned", boardId: "alpha", status: "requested" },
						{ id: "private", boardId: "alpha", status: "attached" },
						{ id: "other", boardId: "beta", status: "requested" },
					],
				}),
			);
		} else if (url.pathname.startsWith("/api/canvas/imports/")) {
			const id = url.pathname.split("/").at(-1);
			const boardId = id === "other" ? "beta" : "alpha";
			res.end(
				JSON.stringify({
					import: { id, boardId, attachmentId: "file", status: id === "cancelled" ? "cancelled" : "requested" },
					attachment: { id: "file", boardId, name: "orders.xlsx" },
				}),
			);
		} else if (url.pathname === "/api/canvas/node") {
			let body = "";
			for await (const chunk of req) body += chunk;
			writes.push(JSON.parse(body).targetBoardId);
			res.end(JSON.stringify({ node: { id: "added" } }));
		} else if (url.pathname === "/api/canvas/edge") {
			res.end(
				JSON.stringify({
					ok: true,
					id: "confirmed",
					from: "pin",
					to: "work",
					type: "flow",
					label: "Next",
					private: "excluded",
				}),
			);
		} else if (url.pathname === "/api/canvas/context-pins") {
			pinWrites.push(req.method!);
			res.end("{}");
		} else if (url.pathname === "/api/workbench/poll") {
			const boardId = req.headers["x-pmx-visit"];
			const rich = { id: "chart", type: "graph", data: { title: `${boardId} chart`, content: "private field" } };
			const app = {
				id: "scenario",
				type: "html",
				data: { html: "<p>Current forecast</p>", content: "<p>Stale forecast</p>" },
			};
			res.end(
				JSON.stringify({
					events: url.searchParams.has("since")
						? [
								{ event: "theme-changed", payload: { theme: "sepia", extra: "private field" } },
								{ event: "canvas-geometry-update", payload: { boardId, nodes: [{ id: "mirror" }] } },
							]
						: [
								{ event: "connected", payload: { workbenchToken: "test" } },
								{
									event: "canvas-layout-update",
									payload: {
										boardId,
										layout: {
											...layout,
											nodes: [
												...layout.nodes,
												rich,
												app,
												{ id: "long", type: "markdown", data: { content: "a".repeat(120000) } },
												{
													id: "long-work",
													type: "status",
													data: { content: "short", detail: "b".repeat(120000) },
												},
											],
										},
									},
								},
							],
				}),
			);
		} else if (url.pathname === "/api/canvas/pinned-context") {
			res.end(
				JSON.stringify({
					pinnedNodeIds: ["pin", "work", "mirror"],
					pinnedBoards: [{ title: "private" }],
				}),
			);
		} else if (url.pathname.endsWith("/remove-shared")) {
			assert.equal(req.headers["x-pmx-workbench-token"], undefined);
			let body = "";
			for await (const chunk of req) body += chunk;
			const { agentId, ...fields } = JSON.parse(body);
			assert.match(agentId, /^roam:worker:/);
			assert.deepEqual(fields, {
				targetBoardId: "alpha",
				expectedBoardId: "alpha",
				expectedContentRevision: 3,
				expectedType: "status",
			});
			res.end('{"removed":"work"}');
		} else if (url.pathname.endsWith("/approval"))
			res.end(JSON.stringify({ id: "alpha", name: "Alpha", stamp: "sample" }));
		else res.end(JSON.stringify({ board: { id: url.pathname.split("/").at(-1) } }));
	});
	daemon.listen(0, "127.0.0.1");
	await once(daemon, "listening");
	t.after(() => daemon.close());
	const address = daemon.address();
	assert.ok(address && typeof address !== "string");
	process.env.PMX_CANVAS_PORT = String(address.port);
	process.env.PMX_ROAM_EXTRACT = join(source, "../../scripts/mac/extract.mjs");
	process.env.PMX_ROAM_SKILLS = join(source, "../../skills/pmx-canvas");
	// Load the real npm payload without the checkout's dev dependencies.
	const root = await mkdtemp(join(tmpdir(), "pmx-plugin-"));
	delete process.env.PMX_ROAM_LINKS;
	t.after(() => rm(root, { recursive: true, force: true }));
	const archive = execFileSync("npm", ["pack", "--silent", "--pack-destination", root], {
		cwd: source,
		encoding: "utf8",
	}).trim();
	execFileSync("tar", ["-xzf", join(root, archive), "-C", root]);
	const packed = join(root, "package");
	let server = await testServer({ plugins: [packed, TEST_MODEL_PROVIDER] }, context);
	const principal = await owner(server, context);
	const { person } = principal;
	const sessions: TestHarness[] = [];
	t.after(async () => {
		for (const h of sessions) await h.close(context);
		await server.close(context);
	});
	async function link(board: string) {
		const h = await testHarness(
			server,
			{ plugins: [packed, join(source, "node_modules/@earendil-works/pi-roam/plugins/mentions")] },
			context,
		);
		sessions.push(h);
		const id = await server.host.root(
			async (ctx) =>
				(
					await makeThing(
						await ctx.get(Things, {}),
						BoardKind,
						{ workspace: h.workspace, name: board, input: { board }, by: { kind: "person", person } },
						ctx,
					)
				).thing,
			context,
		);
		return { h, id };
	}
	const a = await link("alpha");
	const b = await link("beta");
	a.h.respond([
		fauxAssistantMessage([fauxToolCall("canvas_board_image", { boardId: a.id })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("unverified")]),
	]);
	assert.equal((await a.h.ask("What rendered?", context)).status, "done");
	assert.match(a.h.results().at(-1)!.text, /^No image shared\./);
	const add = (id: string) =>
		`return await tools.pskoett__pmx__board__add({board:"${id}",requestId:"note-1",type:"markdown",title:"Note",content:"Hello"})`;
	assert.equal((await call(a.h, add(a.id).replace('requestId:"note-1",', ""))).isError, true);
	const read = (id: string) => `return await tools.pskoett__pmx__board__pinned({board:"${id}"})`;
	assert.equal((await call(b.h, add(a.id))).isError, true);
	assert.equal((await call(b.h, read(a.id))).isError, true);
	for (const { h, id } of [b, a]) assert.equal((await call(h, add(id))).isError, false);
	for (const { h, id } of [a, b]) {
		const guidance = h.sections().get("pmx_canvas");
		assert.ok(guidance);
		assert.ok(guidance.includes(`board="${id}"`));
		assert.ok(guidance.includes('"graphType":"bar"'));
		assert.ok(!guidance.includes(id === a.id ? b.id : a.id));
	}
	assert.deepEqual(writes, ["beta", "alpha"]);
	const search = (id: string) => `return await tools.pskoett__pmx__board__search({board:"${id}"})`;
	assert.equal((await call(b.h, search(a.id))).isError, true);
	const found = await call(a.h, search(a.id));
	assert.match(found.text, /alpha chart/);
	assert.match(found.text, /Current forecast/);
	assert.doesNotMatch(found.text, /Stale forecast/);
	assert.match(found.text, /"links":\["work"\]/);
	assert.doesNotMatch(found.text, /private|mirror|beta chart/);
	const run = (name: string, args: string) =>
		call(a.h, `return await tools.pskoett__pmx__board__${name}({board:"${a.id}",${args}})`);
	assert.match((await run("guide", 'topic:"pmx-canvas"')).text, /name: pmx-canvas/);
	assert.equal((await run("remove", 'kind:"card",id:"mirror",revision:0')).isError, true);
	assert.equal((await run("remove", 'kind:"edge",id:"remote"')).isError, true);
	assert.match((await run("remove", 'kind:"card",id:"work",revision:3')).text, /removed/);
	assert.match((await run("propose", 'action:"delete"')).text, /Waiting for the owner/);
	const mention = async (board: string, card: string) =>
		a.h.host.root(async (ctx) => {
			const expansion = await ctx.get(Expansion, {});
			return JSON.stringify(
				await expansion.expand(
					{
						conversation: "1" as ConversationKey,
						text: "Note",
						mentions: [{ type: CardMention.name, subject: { board, card }, label: "Note", at: 0, end: 4 }],
						deadline: epochOf(Date.now() + 5000),
					},
					ctx,
				),
			);
		}, context);
	assert.match(await mention(a.id, "pin"), /Shared note/);
	assert.match(await mention(a.id, "scenario"), /Current forecast/);
	assert.match(await mention(a.id, "mirror"), /unavailable/);
	assert.doesNotMatch(await mention(b.id, "pin"), /Shared note/);
	assert.equal(
		(
			await call(
				a.h,
				`return await tools.pskoett__pmx__board__revise({board:"${a.id}",card:"mirror",revision:0,title:"Work",content:"no"})`,
			)
		).isError,
		true,
	);
	assert.deepEqual(a.h.errors, []);
	assert.match((await call(a.h, read(a.id))).text, /"count":0/);
	const params = { workspace: a.h.workspace, thing: a.id };
	assert.equal((await run("documents", 'action:"list"')).isError, true);
	await (await server.client(principal, context)).root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, params);
		await assert.rejects(ref.linkChat!({ board: "beta" }, ctx), { code: "forbidden" });
		await assert.rejects(ref.linkChat!({ board: "alpha", job: "other" }, ctx), { code: "forbidden" });
		await assert.rejects(ref.linkChat!({ board: "alpha", job: "cancelled" }, ctx), { code: "forbidden" });
		assert.equal(await ref.linkChat!({ board: "alpha", job: "approved" }, ctx), a.id);
	}, context);
	const pending = await run("documents", 'action:"list"');
	assert.match(pending.text, /approved/);
	assert.doesNotMatch(pending.text, /private|other|unassigned/);
	const second = await link("alpha");
	await (await server.client(principal, context)).root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, { workspace: second.h.workspace, thing: second.id });
		assert.equal(await ref.linkChat!({ board: "alpha" }, ctx), second.id);
		await assert.rejects(ref.linkChat!({ board: "alpha", job: "approved" }, ctx), { code: "forbidden" });
	}, context);
	const otherChat = `return await tools.pskoett__pmx__board__documents({board:"${second.id}",`;
	const otherList = await call(second.h, `${otherChat}action:"list"})`);
	assert.ok(!otherList.isError);
	assert.doesNotMatch(otherList.text, /approved/);
	assert.equal((await call(second.h, `${otherChat}action:"read",id:"approved"})`)).isError, true);
	assert.equal((await run("documents", 'action:"read",id:"unassigned"')).isError, true);
	assert.equal((await run("documents", 'action:"unavailable",id:"unassigned",reason:"No"')).isError, true);
	assert.equal((await run("documents", 'action:"read",id:"other"')).isError, true);
	assert.equal((await run("documents", 'action:"submit",id:"cancelled"')).isError, true);
	const chat = { session: a.h.session, conversation: conversationKey(ROOT_CONVERSATION_ID) };
	const store = await thingsStore(server.host, context);
	for (const role of ["viewer", "participant", "editor"] as const) {
		const { link } = await store.createInvite(
			{ workspace: params.workspace, target: params.thing, uses: 1, role, by: { kind: "person", person } },
			context,
		);
		const identity = await guest(server, { name: role }, context);
		const redeemed = await store.redeemInvite({ link, person: identity.person }, context);
		assert.equal(redeemed.kind, "joined");
		assert.equal(redeemed.thing, params.thing);
		assert.equal((await store.redeemInvite({ link, name: "second guest" }, context)).kind, "refused");
		const client = await server.client(identity, context);
		await client.root(async (ctx) => {
			await assert.rejects(ctx.get(AgentConversation, chat), { code: "forbidden" });
			const ref = await ctx.get(BoardKind.contract, params);
			assert.equal(typeof ref.poll, "function");
			const card = { card: "scenario", revision: 3 };
			assert.equal(await ref.watchApp!({ command: JSON.stringify(card) }, ctx), "accepted");
			assert.equal(!!ref.changeApp, role !== "viewer");
			if (ref.changeApp) {
				const command = JSON.stringify({ ...card, change: { expected: 2, value: 73 } });
				assert.equal(await ref.changeApp({ command }, ctx), "accepted");
			}
			if (role === "editor") {
				await assert.rejects(ref.linkChat!({ board: "alpha" }, ctx), { code: "forbidden" });
				const request = ref.proposals!.value[0];
				await assert.rejects(ref.decide!({ id: request.id, approve: true }, ctx), { code: "forbidden" });
			} else assert.equal(ref.decide, undefined);
			assert.equal(!!ref.comment, role !== "viewer");
			if (ref.comment) {
				const comment = { card: "work", text: "Reviewed", requestId: "reply-1" };
				await ref.comment(comment, ctx);
				await ref.comment(comment, ctx);
				await assert.rejects(ref.comment({ ...comment, text: "Different" }, ctx));
				await ref.comment({ ...comment, requestId: "reply-2" }, ctx);
			}
			assert.equal(!!ref.edit, role === "editor");
			assert.equal(!!ref.respond, role !== "viewer");
			assert.equal(!!ref.myResponse, role !== "viewer");
			if (ref.respond && ref.myResponse) {
				assert.equal(await ref.myResponse({ card: "work" }, ctx), "");
				for (const text of ["draft", `private ${role}`]) await ref.respond({ card: "work", text }, ctx);
				assert.equal(await ref.myResponse({ card: "work" }, ctx), `private ${role}`);
			}
			if (ref.vote) await ref.vote({ card: "work", on: true }, ctx);
		}, context);
	}
	await (await server.client(principal, context)).root(async (ctx) => {
		const conversation = await ctx.get(AgentConversation, chat);
		assert.equal(typeof conversation.entries, "function");
		assert.equal(typeof conversation.submit, "function");
		const ref = await ctx.get(BoardKind.contract, params);
		const other = await ctx.get(BoardKind.contract, { workspace: b.h.workspace, thing: b.id });
		const proposal = ref.proposals!.value[0];
		assert.equal(proposal.board, "alpha");
		assert.deepEqual(other.proposals!.value, []);
		assert.equal(await ref.decide!({ id: proposal.id, approve: false }, ctx), "Cancelled");
		await assert.rejects(ref.decide!({ id: proposal.id, approve: true }, ctx));
		for (const card of ["long", "long-work"]) {
			const [long] = (await ref.search!({ card }, ctx)).cards;
			assert.equal(long.truncated, true);
			assert.equal(long.text.length, 100000);
			await assert.rejects(ref.revise!({ card, revision: long.revision, title: "Keep", content: long.text }, ctx));
		}
		const edge = await ref.edit!(
			{
				method: "POST",
				path: "/api/canvas/edge",
				expectedBoardId: "alpha",
				body: JSON.stringify({ from: "pin", to: "work", type: "flow", label: "Next" }),
			},
			ctx,
		);
		assert.deepEqual(JSON.parse(edge.body), {
			ok: true,
			id: "confirmed",
			from: "pin",
			to: "work",
			type: "flow",
			label: "Next",
		});
		assert.equal(ref.review?.value.votes.length, 2);
		assert.equal(ref.review?.value.comments.length, 4);
		assert.deepEqual(ref.review?.value.responses, [{ card: "work", count: 2 }]);
		assert.doesNotMatch(JSON.stringify(ref.review?.value), /private/);
		assert.equal(await ref.myResponse!({ card: "work" }, ctx), "");
		assert.deepEqual(other.review?.value.responses, []);
		assert.equal(other.review?.value.votes.length, 0);
		await ref.shareSelection!({ ids: ["chart"] }, ctx);
		assert.deepEqual((await ref.selection!({}, ctx)).cards, [
			{ id: "chart", type: "graph", title: "alpha chart", text: "" },
		]);
		assert.equal((await other.selection!({}, ctx)).count, 0);
		const delta = await ref.poll!({ since: "2", session: "s" }, ctx);
		assert.doesNotMatch(delta, /mirror|private field|beta chart/);
		assert.match(delta, /alpha chart/);
		assert.deepEqual(
			JSON.parse(delta).events.find((e: { event: string }) => e.event === "theme-changed"),
			{
				event: "theme-changed",
				payload: { theme: "sepia" },
			},
		);
		await ref.edit!(
			{
				method: "POST",
				path: "/api/canvas/context-pins",
				expectedBoardId: "alpha",
				body: JSON.stringify({ mode: "add", nodeIds: ["pin", "work"] }),
			},
			ctx,
		);
	}, context);
	const result = await call(a.h, read(a.id));
	assert.deepEqual(pinWrites, []);
	assert.match(result.text, /"text":"Shared note"/);
	assert.match(result.text, /todo: Review draft/);
	assert.doesNotMatch(result.text, /private/);
	// Upgrade with existing conversations, before the owner opens either board.
	for (const h of sessions.splice(0)) await h.close(context);
	process.env.PMX_ROAM_LINKS = root;
	server = await server.restart(context);
	await server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		await things.remove({ thing: b.id }, ctx);
		await assert.rejects(
			makeThing(
				things,
				BoardKind,
				{
					workspace: b.h.workspace,
					name: "replacement",
					input: { board: "alpha" },
					by: { kind: "person", person },
				},
				ctx,
			),
			{ code: "forbidden" },
		);
	}, context);
	await (await server.client(principal, context)).root(async (ctx) => {
		const ref = await ctx.get(BoardKind.contract, params);
		assert.equal(await ref.linkChat!({ board: "alpha" }, ctx), a.id);
		await writeFile(join(root, a.h.workspace), "previous-thing");
		await assert.rejects(ref.linkChat!({ board: "alpha" }, ctx), { code: "forbidden" });
		await assert.rejects(ref.status!({}, ctx), { code: "forbidden" });
	}, context);
});
