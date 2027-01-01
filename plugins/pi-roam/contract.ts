// A PMX board in Pi Roam (`pskoett.pmx.board`): a thing in a place (a session, a project) bound to one board of the
// local PMX Canvas server. The binding is made once and never changes, so a thing's tools and frame always reach the
// same board. Read opens the board and reads its pinned context; Write also edits it. Data only: every facet imports it.
import {
	arr,
	bool,
	editor,
	type IdOf,
	int,
	method,
	num,
	obj,
	oneOf,
	opt,
	participant,
	Server,
	str,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { toolSwitches } from "@earendil-works/pi-roam/v1/harness";
import { defineMentionType } from "@earendil-works/pi-roam/v1/mentions";
import { messages } from "./messages.ts";
import { pmxPlugin } from "./plugin.ts";

/** A board thing's one view: the PMX workbench on its board. */
export const BoardView = pmxPlugin.view("board");

/** The PMX Canvas app: a place's bound boards, and binding another. */
export const PmxApp = pmxPlugin.app("canvas");

/** A card as the pinned context gives it to an agent. */
export const PinnedCard = obj({ id: str(), type: str(), title: str(), text: str() });

/** A board's pinned context: what the people on the board pinned for the agent. */
export const PinnedContext = obj({ board: str(), count: int(), cards: arr(PinnedCard) });

const Summary = obj({ id: str(), name: str() });
export const Library = pmxPlugin.remote("library", {
	version: 1,
	params: {},
	hostAddress: () => Server(),
	admission: obj({}),
	state: {},
	methods: {
		list: method(obj({}), arr(Summary)),
		create: method(obj({ name: str({ min: 1, max: 120 }) }), Summary),
		newSession: method(obj({ name: str({ min: 1, max: 120 }) }), WorkspaceId),
	},
});
export const Review = obj({
	activity: arr(obj({ author: str(), text: str() })),
	comments: arr(obj({ card: str(), author: str(), text: str(), requestId: str() })),
	votes: arr(obj({ card: str(), author: str() })),
	responses: arr(obj({ card: str(), count: int() })),
	reads: arr(obj({ nodeId: str(), lastReadAt: str(), readRevision: int(), readCount: int() })),
	pins: arr(str()),
	selection: arr(str()),
});
export const Cursor = obj({ x: num(), y: num() });
const requestId = str({ min: 1, max: 100 });
export const Query = { query: opt(str({ max: 200 })), card: opt(str()), offset: opt(int({ min: 0 })) };
export const Results = obj({
	count: int(),
	edges: arr(obj({ id: str(), from: str(), to: str(), label: str() })),
	annotations: arr(obj({ id: str(), text: str() })),
	cards: arr(
		obj({ id: str(), type: str(), title: str(), text: str(), truncated: bool(), revision: int(), links: arr(str()) }),
	),
});
export const Removal = {
	kind: oneOf("card", "edge", "annotation"),
	id: str({ min: 1 }),
	revision: opt(int({ min: 0 })),
};
export const BoardAction = { action: oneOf("clear", "delete") };
export const Documents = {
	action: oneOf("list", "read", "submit", "unavailable"),
	id: opt(str({ min: 1, max: 100 })),
	offset: opt(int({ min: 0 })),
	sections: opt(arr(obj({ title: str(), markdown: str(), reference: opt(str()) }), { min: 1, max: 32 })),
	reason: opt(str({ min: 1, max: 4000 })),
};
export const Proposal = obj({ ...BoardAction, id: str(), name: str(), board: str(), stamp: str(), expires: int() });
export const Guide = {
	topic: oneOf(
		"pmx-canvas",
		"workbench-workflows",
		"html-primitives",
		"ax-html-control-surface",
		"full-reference",
		"excalidraw-diagram-authoring",
	),
	offset: opt(int({ min: 0 })),
};
export const Revision = {
	card: str(),
	revision: int({ min: 0 }),
	title: str({ min: 1, max: 200 }),
	content: str({ max: 100_000 }),
};
export const Arrange = { updates: arr(obj({ id: str(), position: Cursor }), { min: 1, max: 40 }) };
export const Connect = { from: str(), to: str(), label: str({ max: 200 }), requestId };
export const Group = { title: str({ min: 1, max: 200 }), childIds: arr(str(), { min: 1, max: 40 }), requestId };
export const Intent = { text: str({ min: 1, max: 240 }) };
export const CardFields = {
	requestId,
	type: oneOf("markdown", "status", "mermaid", "diff", "html", "image", "graph", "json-render"),
	title: str({ min: 1, max: 200 }),
	content: str({ max: 100_000 }),
};

/** A board of the local PMX server, bound for good when the thing is made. */
export const BoardKind = pmxPlugin.thing("board", {
	version: 1,
	override: true,
	// People choose which local board a place may reach; agents get no make.
	make: { atLeast: editor, for: "people" },
	input: obj({ board: str({ min: 1, max: 200 }) }),
	state: { review: Review, proposals: arr(Proposal) },
	methods: {
		linkChat: method(obj({ board: str(), job: opt(str()) }), str()),
		screenshot: method(
			obj({ nodeId: str(), conversation: str(), provider: str(), account: str(), model: str() }),
			str(),
		),
		documents: method(obj(Documents), str()),
		guide: method(obj(Guide), str()),
		remove: method(obj(Removal), obj({ removed: str() })),
		propose: method(obj(BoardAction), str()),
		decide: method(obj({ id: str(), approve: bool() }), str()),
		bookmarks: method(obj({ card: opt(str()), on: opt(bool()) }), arr(Summary)),
		watchApp: method(obj({ command: str({ max: 2048 }) }), str()),
		changeApp: method(obj({ command: str({ max: 2048 }) }), str()),
		search: method(obj(Query), Results),
		revise: method(obj(Revision), obj({ revision: int() })),
		connect: method(obj(Connect), obj({ edge: str() })),
		group: method(obj(Group), obj({ card: str() })),
		arrange: method(obj(Arrange), obj({})),
		intent: method(obj(Intent), obj({})),
		point: method(Cursor, arr(obj({ author: str(), x: num(), y: num() }))),
		comment: method(obj({ card: str(), text: str({ min: 1, max: 2000 }), requestId }), obj({})),
		vote: method(obj({ card: str(), on: bool() }), obj({})),
		respond: method(obj({ card: str(), text: str({ max: 2000 }) }), obj({})),
		myResponse: method(obj({ card: str() }), str()),
		shareSelection: method(obj({ ids: arr(str(), { max: 20 }) }), obj({})),
		history: method(obj({ direction: oneOf("undo", "redo") }), bool()),
		selection: method(obj({}), PinnedContext),
		surface: method(obj({ path: str() }), str()),
		poll: method(obj({ since: str(), session: str() }), str()),
		status: method(obj({}), str()),
		render: method(obj({ markdown: str() }), str()),
		edit: method(
			obj({ method: oneOf("POST", "PATCH", "DELETE"), path: str(), body: str(), expectedBoardId: str() }),
			obj({ status: int(), body: str() }),
		),
		addCard: method(obj(CardFields), obj({ card: str() })),
		/** The board's pinned cards. */
		pinnedContext: method(obj({}), PinnedContext),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["pinnedContext", "selection", "search", "guide", "screenshot"],
			atLeast: viewer,
		},
		view: {
			label: messages.message("view"),
			gives: ["poll", "render", "status", "surface", "point", "review", "watchApp", "bookmarks"],
			for: "people",
			atLeast: viewer,
		},
		discuss: {
			label: messages.message("discuss"),
			gives: ["comment", "vote", "respond", "myResponse", "changeApp"],
			for: "people",
			atLeast: participant,
		},
		curate: {
			label: messages.message("tickPin"),
			gives: ["edit", "shareSelection", "history", "proposals", "decide", "linkChat"],
			for: "people",
			atLeast: editor,
		},
		write: {
			label: messages.message("tickWrite"),
			gives: [
				"read",
				"addCard",
				"revise",
				"connect",
				"group",
				"arrange",
				"intent",
				"remove",
				"propose",
				"documents",
			],
			atLeast: editor,
		},
	},
});

/** A board thing's id. */
export type BoardId = IdOf<typeof BoardKind>;
export const BoardId = str<BoardId>();
export const CardMention = defineMentionType(
	pmxPlugin.id("card"),
	obj({ board: BoardId, card: str({ min: 1, max: 200 }) }),
);

/** The agents' tool switches, each its tool's last part (`pskoett__pmx__board__add`). */
export const PMX_SWITCHES = [
	"add",
	"pinned",
	"selection",
	"search",
	"revise",
	"connect",
	"group",
	"arrange",
	"intent",
	"remove",
	"propose",
	"documents",
	"guide",
] as const;

/** The PMX tools: which a place's agents have. Which boards they reach is each board thing's Read and Write. */
export const PmxToolsKind = pmxPlugin.thing("tools", toolSwitches(PMX_SWITCHES, "PMX Canvas tools"));
