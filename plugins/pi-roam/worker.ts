// The agents' PMX tools, from the PMX tools set. Each opens the board thing it names for its call, as the agents, with
// the tick it needs there: a tool reaches only the PMX board that thing is bound to.
import {
	agentKind,
	agentTool,
	type Ctx,
	defineFacet,
	int,
	isChordError,
	obj,
	type PiRoamPrincipal,
	str,
	Workspace,
	withTicks,
} from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	switchedTools,
	switchesTools,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { mentionExpander, thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	Arrange,
	BoardId,
	BoardKind,
	CardFields,
	CardMention,
	Connect,
	Group,
	Intent,
	PinnedContext,
	PMX_SWITCHES,
	PmxToolsKind,
	Query,
	Results,
	Revision,
} from "./contract.ts";

/** The tools' namespace, the board kind's: its one line in every request. */
const BOARDS = {
	name: agentKind(BoardKind.name),
	description:
		"PMX Canvas: search shared cards, revise dashboards and organize a board. Announce intent before editing.",
};

/** Where a board's id comes from, as the tools' descriptions say it. */
const BOARD_FROM = `\`board\` from ${agentTool(Workspace.name, "things")} (kind ${agentKind(BoardKind.name)})`;

export default defineFacet((_host, self) => {
	async function mentionReader(board: BoardId, ctx: Ctx<PiRoamPrincipal>) {
		try {
			return await getThingWith(BoardKind, board, "read", ctx);
		} catch (error) {
			if (isChordError(error, "forbidden")) return undefined;
			throw error;
		}
	}
	mentionExpander(self, CardMention, {
		ids: ({ board, card }) => [
			["board", board],
			["card", card],
		],
		available: async (subject, _at, ctx) => ({
			kind: (await mentionReader(subject.board, ctx)) ? "readable" : "unavailable",
		}),
		expand: async (subject, _at, budget, ctx) => {
			const reader = await mentionReader(subject.board, ctx);
			const card = reader && (await reader.search({ card: subject.card }, ctx)).cards[0];
			if (!card) return { kind: "unavailable" };
			const text = JSON.stringify(card);
			const fits = budget.lines > 0 && new TextEncoder().encode(text).length <= budget.bytes;
			return {
				kind: "expanded",
				attributes: [],
				content: fits ? [{ type: "text", text }] : [],
				...(!fits ? { cut: "Use PMX search with the card ID." } : {}),
			};
		},
	});
	thingMention(self, BoardKind, {
		expand: async (ref, budget, ctx) => {
			const reader = withTicks(ref, "read");
			if (!reader) return { kind: "unavailable" };
			const { cards } = await reader.selection({}, ctx);
			const text = JSON.stringify(cards);
			return {
				kind: "expanded",
				content: [
					{
						type: "text",
						text:
							new TextEncoder().encode(text).length <= budget.bytes
								? text
								: "Selection too large. Use selection.",
					},
				],
			};
		},
	});
	switchedTools(
		self,
		PmxToolsKind,
		[
			add(),
			pinned("pinned"),
			pinned("selection"),
			defineTool({
				name: agentTool(BoardKind.name, "search"),
				description: `List or search shared cards (${BOARD_FROM}), 20 per page. Set card to read a specific ID. If truncated, do not replace the card. Viewer specs are private.`,
				parameters: obj({ board: BoardId, ...Query }),
				structuredOutputSchema: Results,
				replay: "safe",
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "read", ctx)).search(args, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: agentTool(BoardKind.name, "revise"),
				description: `Replace a card in place (${BOARD_FROM}). Use revision from search and the same content format as add. On conflict re-read before editing.`,
				parameters: obj({ board: BoardId, ...Revision }),
				structuredOutputSchema: obj({ revision: int() }),
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).revise(args, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: agentTool(BoardKind.name, "arrange"),
				description: `Move listed ungrouped cards to absolute x,y world coordinates (${BOARD_FROM}).`,
				parameters: obj({ board: BoardId, ...Arrange }),
				structuredOutputSchema: obj({}),
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).arrange(args, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: agentTool(BoardKind.name, "group"),
				description: `Frame listed cards (${BOARD_FROM}). Use a fresh requestId; reuse for retries.`,
				parameters: obj({ board: BoardId, ...Group }),
				structuredOutputSchema: obj({ card: str() }),
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).group(args, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: agentTool(BoardKind.name, "connect"),
				description: `Link two cards (${BOARD_FROM}). Use a fresh requestId; reuse for retries.`,
				parameters: obj({ board: BoardId, ...Connect }),
				structuredOutputSchema: obj({ edge: str() }),
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).connect(args, ctx),
							context,
						),
					),
			}),
			defineTool({
				name: agentTool(BoardKind.name, "intent"),
				description: `Tell collaborators your next action (${BOARD_FROM}). Shared text only.`,
				parameters: obj({ board: BoardId, ...Intent }),
				structuredOutputSchema: obj({}),
				execute: async ({ board, ...args }, _, context) =>
					answered(
						await chord(
							async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).intent(args, ctx),
							context,
						),
					),
			}),
		],
		BOARDS,
	);
	switchesTools(self, PmxToolsKind, {
		description: BOARDS.description,
		names: PMX_SWITCHES,
		seed: "PMX Canvas tools",
	});
});

/** pskoett__pmx__board__add: adds a card. */
function add() {
	return defineTool({
		name: agentTool(BoardKind.name, "add"),
		description: `Adds a shared card to a PMX board (${BOARD_FROM}). Supply a fresh requestId and reuse for retries. Use content for Markdown, a to-do's detail (status), Mermaid source, a unified diff, inline HTML, a raster data URI (image), or JSON text (json-render spec or graph with graphType and data). For a multiplayer HTML app use <script type="application/pmx+json">{"version":1,"key":"sales","scope":"compose","prompt":"Revenue","columns":2,"fields":[{"key":"qty","scope":"shared","prompt":"Units","max":100},{"key":"price","scope":"shared","prompt":"Price","max":100}],"outputs":[{"label":"Total","formula":["qty","price","*"]}]}</script>. Use 1–24 fields with max 1–100 or options like ["No","Yes"]. Scopes: shared, personal, poll or sealed. Postfix formulas accept only shared keys, numbers and + - * / min max. Keep keys, scope and range or choices stable when revising to retain data. For a live summary put {"version":1,"scope":"digest","prompt":"Summary"} inside the same tag and connect from it to source notes/tasks. Answers { card }.`,
		parameters: obj({ board: BoardId, ...CardFields }),
		structuredOutputSchema: obj({ card: str() }),
		execute: async ({ board, ...card }, _api, context) =>
			answered(
				await chord(
					async (ctx) => (await getThingWith(BoardKind, board, "write", ctx)).addCard(card, ctx),
					context,
				),
			),
	});
}

/** pskoett__pmx__board__pinned: the board's pinned context. */
function pinned(source: "pinned" | "selection") {
	return defineTool({
		name: agentTool(BoardKind.name, source),
		description:
			`Reads ${source === "pinned" ? "cards pinned in Roam" : "the selection explicitly shared with Pi"} on a PMX board (${BOARD_FROM}): ` +
			"each card's id, type, title and text. Answers `{ board, count, cards }`.",
		parameters: obj({ board: BoardId }),
		structuredOutputSchema: PinnedContext,
		replay: "safe",
		execute: async ({ board }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const read = await getThingWith(BoardKind, board, "read", ctx);
					return source === "pinned" ? read.pinnedContext({}, ctx) : read.selection({}, ctx);
				}, context),
			),
	});
}
