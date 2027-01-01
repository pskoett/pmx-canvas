import { forbidden, invalid } from "@earendil-works/pi-roam/v1";
import {
	displayFields,
	embeddedRaster as raster,
	localCardTypes as types,
	isLocalSharedCard as visible,
} from "./canvas-node-kind.ts";
export { visible };

type Fields = Record<string, unknown>;
export type Card = { id: string; type: string; data: Fields } & Fields;
type Edge = { id: string; from: string; to: string; toBoardId?: string } & Fields;
export type Layout = { nodes: Card[]; edges: Edge[]; annotations: Fields[]; viewport: unknown; theme: string };

function pick(input: Fields, keys: string[]) {
	return Object.fromEntries(keys.filter((k) => Object.hasOwn(input, k)).map((k) => [k, input[k]]));
}

const geometry = ["position", "size", "zIndex", "collapsed"];
const styling = ["color", "display", "fit", "workState", "detail", "progress", "userResized"];
const relation = ["type", "kind", "reason", "label", "style", "animated"];

export function projectEdge(edge: Edge) {
	return pick(edge, ["id", "from", "to", ...relation]);
}

export function project(card: Card) {
	return {
		...pick(card, [...geometry, "contentRevision"]),
		id: card.id,
		type: card.type,
		data: {
			...pick(card.data, [
				"title",
				"color",
				"parentGroup",
				"children",
				"strictSize",
				"userResized",
				"frameMode",
				...displayFields[card.type as keyof typeof displayFields].filter((k) => k !== "spec" && k !== "activeTool"),
			]),
			...(card.type === "image" ? pick(card.data, ["src"]) : {}),
			...(["graph", "json-render"].includes(card.type)
				? {
						url: `/api/canvas/json-render/view?nodeId=${encodeURIComponent(card.id)}`,
						specVersion: card.data.specVersion,
						trustedDomain: true,
						axCapabilities: { enabled: false },
					}
				: {}),
		} as Fields,
	};
}

// Imported groups can carry the filename as their title. Hide ancestors with their private sources.
export function sharedCards(layout: Layout) {
	const byId = new Map(layout.nodes.map((n) => [n.id, n]));
	for (const node of layout.nodes) {
		if (visible(node)) continue;
		byId.delete(node.id);
		let parent = node.data.parentGroup;
		while (typeof parent === "string" && byId.has(parent)) {
			const group = byId.get(parent)!;
			byId.delete(parent);
			parent = group.data.parentGroup;
		}
	}
	// Keep siblings in a hidden frame out of the editable projection as well.
	for (const node of byId.values()) {
		const seen = new Set<string>();
		let parent = node.data.parentGroup;
		while (typeof parent === "string") {
			if (!byId.has(parent) || seen.has(parent)) {
				byId.delete(node.id);
				break;
			}
			seen.add(parent);
			parent = byId.get(parent)!.data.parentGroup;
		}
	}
	return byId;
}

export function projectLayout(layout: Layout) {
	const nodes = Array.from(sharedCards(layout).values(), project);
	const ids = new Set(nodes.map((n) => n.id));
	for (const { data } of nodes) {
		if (typeof data.parentGroup === "string" && !ids.has(data.parentGroup)) delete data.parentGroup;
		if (Array.isArray(data.children)) data.children = data.children.filter((id) => ids.has(id));
	}
	const edges = layout.edges.filter((e) => !e.toBoardId && ids.has(e.from) && ids.has(e.to)).map(projectEdge);
	return { nodes, edges, annotations: layout.annotations, viewport: layout.viewport, theme: layout.theme };
}

export function checkMarkdown(content: unknown) {
	if (content !== undefined && typeof content !== "string") throw invalid("args", "Markdown must be text.");
	if (typeof content === "string" && (content.includes("[[") || content.includes("\\[")))
		throw invalid("args", "Wiki references are unavailable in Roam.");
}

export function createFields(type: string, content: string) {
	if (type === "markdown") checkMarkdown(content);
	if (type === "html" && !content.includes("<"))
		throw invalid("args", "Provide inline HTML markup, never a filename.");
	if (type === "image" && !raster.test(content)) throw invalid("args", "Use an embedded PNG, JPEG, GIF or WebP.");
	if (type === "status") return { type, data: { workState: "todo", detail: content } };
	if (type === "graph")
		return pick(JSON.parse(content), [
			"graphType",
			"data",
			"xKey",
			"yKey",
			"zKey",
			"nameKey",
			"axisKey",
			"barKey",
			"lineKey",
			"labelKey",
			"targetKey",
			"rangesKey",
			"beforeKey",
			"afterKey",
			"beforeLabel",
			"afterLabel",
			"aggregate",
			"colorBy",
			"series",
			"metrics",
			"valueKey",
		]);
	if (type === "json-render") return { spec: JSON.parse(content) };
	return { type, content };
}

// Rebuild the daemon request from known fields. Neither query strings nor nested card data
// may direct the daemon to a workspace file, another board, a live task or an external URL.
export function editRequest(
	board: string,
	layout: Layout,
	edit: { method: string; path: string; body: string; expectedBoardId: string },
) {
	const deny = (): never => {
		throw forbidden("pskoett.pmx: unsupported edit or board target");
	};
	const { method, path, body, expectedBoardId } = edit;
	const [route, query] = path.split("?");
	const params = new URLSearchParams(query);
	const input: Fields = JSON.parse(body);
	if (
		expectedBoardId !== board ||
		(params.has("expectedBoardId") && params.get("expectedBoardId") !== board) ||
		(input.expectedBoardId !== undefined && input.expectedBoardId !== board) ||
		input.targetBoardId !== undefined ||
		input.destinationBoardId !== undefined ||
		input.toBoardId !== undefined ||
		(input.boardId !== undefined && (method !== "POST" || route !== "/api/canvas/node" || input.boardId !== board))
	)
		deny();
	const cards = sharedCards(layout);
	const card = (id: unknown) => (typeof id === "string" ? (cards.get(id) ?? deny()) : deny());
	function members(ids: unknown) {
		if (!Array.isArray(ids)) return deny();
		return ids.map((id) => card(id).id);
	}
	const match = /^\/api\/canvas\/(node|edge|annotation)\/([\w-]+)$/.exec(route);
	const id = match?.[2];
	const action = `${method} ${match ? `/api/canvas/${match[1]}/:id` : route}`;
	let fields: Fields;
	switch (action) {
		case "POST /api/canvas/node":
		case "PATCH /api/canvas/node/:id": {
			const node = id ? card(id) : undefined;
			const type = node?.type ?? String(input.type);
			if (!types.has(type) || input.persistFile || input.refresh || (node?.data.path && input.content !== undefined))
				deny();
			if (type === "markdown") checkMarkdown(input.content);
			if (
				type === "html" &&
				input.content !== undefined &&
				(typeof input.content !== "string" || !input.content.includes("<"))
			)
				deny();
			if (
				type === "image" &&
				(!node || input.content !== undefined) &&
				(typeof input.content !== "string" || !raster.test(input.content))
			)
				deny();
			if (["graph", "json-render"].includes(type) && (!node || input.content !== undefined)) deny();
			fields = pick(input, ["title", "content", "expectedContentRevision", ...geometry]);
			if (node) fields.localOnly = true;
			if (!node) Object.assign(fields, { type }, pick(input, ["x", "y", "width", "height"]));
			if (input.data) fields.data = pick(input.data as Fields, styling);
			if (input.children !== undefined) {
				if (!node || node.type !== "group" || input.expectedContentRevision !== (node.contentRevision ?? 0))
					return deny();
				const before = members(node.data.children);
				const after = members(input.children);
				const removed = before.filter((child) => !after.includes(child));
				if (
					removed.length !== 1 ||
					after.length !== before.length - 1 ||
					before.filter((child) => child !== removed[0]).some((child, i) => child !== after[i]) ||
					before.some((child) => card(child).data.parentGroup !== node.id)
				)
					return deny();
				fields.children = after;
			}
			break;
		}
		case "POST /api/canvas/update": {
			const updates = input.updates;
			if (!Array.isArray(updates)) return deny();
			fields = {
				localOnly: true,
				...pick(input, ["arrange", "recordHistory"]),
				updates: updates.map((u) => ({ id: card(u.id).id, ...pick(u, geometry) })),
			};
			break;
		}
		case "POST /api/canvas/context-pins":
			if (input.mode !== "add" && input.mode !== "remove") deny();
			fields = { mode: input.mode, nodeIds: members(input.nodeIds) };
			break;
		case "POST /api/canvas/edge":
			fields = { from: card(input.from).id, to: card(input.to).id, ...pick(input, relation) };
			break;
		case "PATCH /api/canvas/edge/:id":
		case "DELETE /api/canvas/edge": {
			const edge = layout.edges.find((e) => e.id === (id ?? input.edge_id) && !e.toBoardId) ?? deny();
			card(edge.from);
			card(edge.to);
			fields = id ? pick(input, relation) : { edge_id: edge.id };
			break;
		}
		case "DELETE /api/canvas/node/:id":
		case "POST /api/canvas/group/ungroup": {
			const node = card(id ?? input.groupId);
			if ((!id && node.type !== "group") || !/^[\w-]+$/.test(node.id)) deny();
			const revision = params.get("expectedContentRevision") ?? input.expectedContentRevision;
			if (revision === undefined || revision === null || revision === "") deny();
			// A distinct path makes older daemons fail closed instead of ignoring the guard.
			return {
				method: "POST",
				path: `/api/canvas/node/${node.id}/remove-local`,
				body: JSON.stringify({
					targetBoardId: board,
					expectedBoardId: board,
					expectedContentRevision: Number(revision),
					expectedType: node.type,
				}),
			};
		}
		case "POST /api/canvas/group":
			fields = {
				localOnly: true,
				...pick(input, ["title", "color", "x", "y", "width", "height"]),
				childIds: members(input.childIds ?? []),
			};
			break;
		case "POST /api/canvas/group/add":
			fields = {
				localOnly: true,
				groupId: card(input.groupId).id,
				...(input.childIds ? { childIds: members(input.childIds), childLayout: input.childLayout } : {}),
			};
			break;
		case "POST /api/canvas/annotation":
		case "PATCH /api/canvas/annotation/:id":
		case "DELETE /api/canvas/annotation/:id":
			fields = pick(input, ["type", "points", "color", "width", "text", "label"]);
			if (!id) fields.id = input.id;
			break;
		default:
			return deny();
	}
	if (method === "DELETE") {
		const guards = new URLSearchParams({ targetBoardId: board, expectedBoardId: board });
		if (params.has("expectedContentRevision"))
			guards.set("expectedContentRevision", params.get("expectedContentRevision")!);
		if (fields.edge_id) guards.set("edge_id", String(fields.edge_id));
		return { path: `${route}?${guards}`, method };
	}
	return { path: route, method, body: JSON.stringify({ ...fields, targetBoardId: board, expectedBoardId: board }) };
}
