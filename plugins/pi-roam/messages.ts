// The plugin's texts people read: its ticks, its kinds, its app and its tools' switches.

import { pmxPlugin } from "./plugin.ts";

export const messages = pmxPlugin.messages({
	en: {
		kindTitle: "PMX board",
		cardTitle: "PMX card",
		app: "PMX Canvas",
		view: "Board",
		tickRead: "Read",
		discuss: "Comment, vote and respond privately",
		selection: "Read shared selection",
		tickWrite: "Edit shared cards and connections",
		search: "Search and read shared cards",
		guide: "Read PMX authoring guides",
		documents: "Process requested document imports",
		propose: "Request owner approval to clear or delete a board",
		remove: "Remove shared items",
		revise: "Revise a card",
		arrange: "Arrange cards",
		connect: "Connect cards",
		group: "Group cards",
		intent: "Announce an intent",
		tickPin: "Edit board and pin cards",
		toolsTitle: "PMX Canvas tools",
		toolsNote: "Agents can read and edit shared cards on boards linked in this session.",
		toolsHidden: "Disabled here: agents here and below get no PMX Canvas tools.",
		toolAdd: "Add a card",
		toolPinned: "Read the pinned context",
		noPlace: "Open a session or project, then switch to PMX Canvas.",
		bind: "Link a local board. Viewers see shared cards. Participants can comment and vote. Editors can change cards and share context with Pi.",
		bindButton: "Open",
		loading: "Loading…",
	},
});
