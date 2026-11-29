const VIEW_CONFIG = {
	fetching: {
		title: "Fetching",
		description: "Monitor publisher fetch cycles and the next scheduled check.",
		columns: [
			{ label: "Source", key: "source" },
			{ label: "Publisher", key: "publisher" },
			{ label: "Domain", key: "domain" },
			{ label: "First content", key: "firstContentDate" },
			{ label: "Last content", key: "lastContentDate" },
			{ label: "Last fetch", key: "lastFetchAt" },
			{ label: "Fetched", key: "total", numeric: true },
			{ label: "Status", key: "fetchStatus" },
		],
		errorTitle: "Fetch errors",
		errorCategory: "fetching",
	},
	processing: {
		title: "Processing",
		description: "Track raw documents as they are enriched for search.",
		columns: [
			{ label: "Source", key: "source" },
			{ label: "Publisher", key: "publisher" },
			{ label: "Domain", key: "domain" },
			{ label: "Total", key: "total", numeric: true },
			{ label: "Processed", key: "processed", numeric: true },
			{ label: "Remaining", key: "remaining", numeric: true },
			{ label: "Progress", key: "progress", numeric: true },
			{ label: "Status", key: "processingStatus" },
		],
		errorTitle: "Processing errors",
		errorCategory: "processing",
	},
};

const state = {
	view: "fetching",
	snapshot: null,
	connected: false,
	firstRequestFinished: false,
	drawers: { fetching: false, processing: false },
	sorting: {
		fetching: { key: "source", direction: "ascending" },
		processing: { key: "source", direction: "ascending" },
	},
	tableScroll: {
		fetching: { top: 0, left: 0 },
		processing: { top: 0, left: 0 },
	},
};

const content = document.querySelector("#dashboard-content");
const title = document.querySelector("#view-title");
const description = document.querySelector("#view-description");
const connectionLabel = document.querySelector("#connection-label");
const updatedAt = document.querySelector("#updated-at");

initialize();

function initialize() {
	for (const button of document.querySelectorAll(".nav-item")) {
		button.addEventListener("click", () => selectView(button.dataset.view));
	}

	document.addEventListener("visibilitychange", () => {
		if (!document.hidden) void requestSnapshot();
	});

	renderView();
	void requestSnapshot();
	setInterval(() => {
		if (!document.hidden) void requestSnapshot();
	}, 1000);
	setInterval(refreshCountdowns, 1000);
}

async function requestSnapshot() {
	try {
		const response = await fetch("/api/dashboard", { cache: "no-store" });
		if (!response.ok) throw new Error(`Dashboard returned ${response.status}`);

		const snapshot = await response.json();
		const hasChanged = !state.snapshot || state.snapshot.version !== snapshot.version;
		state.snapshot = snapshot;
		state.connected = true;
		state.firstRequestFinished = true;
		updateConnection();
		updateErrorCounts();
		if (hasChanged) renderView();
	} catch {
		state.connected = false;
		state.firstRequestFinished = true;
		updateConnection();
		if (!state.snapshot) renderView();
	}
}

function selectView(view) {
	if (!VIEW_CONFIG[view] || state.view === view) return;
	state.view = view;

	for (const button of document.querySelectorAll(".nav-item")) {
		button.classList.toggle("active", button.dataset.view === view);
	}
	renderView();
}

function renderView() {
	const config = VIEW_CONFIG[state.view];
	title.textContent = config.title;
	description.textContent = config.description;

	const fragment = document.createDocumentFragment();
	fragment.append(createTable(config));
	fragment.append(createErrorDrawer(config));
	content.replaceChildren(fragment);
	updateConnection();
	updateErrorCounts();
}

function createTable(config) {
	const region = element("div", "table-region");
	const table = document.createElement("table");
	const head = document.createElement("thead");
	const headerRow = document.createElement("tr");

	for (const column of config.columns) headerRow.append(createSortableHeading(column));

	head.append(headerRow);
	table.append(head, createTableBody(config.columns.length));
	region.append(table);
	region.scrollTop = state.tableScroll[state.view].top;
	region.scrollLeft = state.tableScroll[state.view].left;
	region.addEventListener("scroll", () => {
		state.tableScroll[state.view] = { top: region.scrollTop, left: region.scrollLeft };
	});
	return region;
}

function createSortableHeading(column) {
	const sorting = state.sorting[state.view];
	const isActive = sorting.key === column.key;
	const heading = document.createElement("th");
	const button = element("button", "sort-button");
	const indicator = element("span", "sort-indicator");
	heading.scope = "col";
	heading.setAttribute("aria-sort", isActive ? sorting.direction : "none");
	if (column.numeric) heading.className = "numeric";

	button.type = "button";
	button.addEventListener("click", () => updateSorting(column.key));
	button.append(document.createTextNode(column.label), indicator);
	indicator.setAttribute("aria-hidden", "true");
	indicator.textContent = "↕";
	if (isActive) indicator.textContent = sorting.direction === "ascending" ? "▲" : "▼";
	heading.append(button);
	return heading;
}

function createTableBody(columnCount) {
	const body = document.createElement("tbody");
	if (!state.snapshot) {
		body.append(state.firstRequestFinished ? createMessageRow(columnCount) : createLoadingRow(columnCount));
		return body;
	}
	if (state.snapshot.rows.length === 0) {
		body.append(createEmptyRow(columnCount));
		return body;
	}

	for (const row of getSortedRows(state.snapshot.rows)) {
		body.append(state.view === "fetching" ? createFetchingRow(row) : createProcessingRow(row));
	}
	return body;
}

function updateSorting(key) {
	const sorting = state.sorting[state.view];
	if (sorting.key === key) {
		sorting.direction = sorting.direction === "ascending" ? "descending" : "ascending";
	} else {
		sorting.key = key;
		sorting.direction = "ascending";
	}
	state.tableScroll[state.view].top = 0;
	renderView();
}

function getSortedRows(rows) {
	const sorting = state.sorting[state.view];
	return [...rows].sort((left, right) => compareRows(left, right, sorting));
}

function compareRows(left, right, sorting) {
	const leftValue = getSortValue(left, sorting.key);
	const rightValue = getSortValue(right, sorting.key);
	if (leftValue === null && rightValue === null) return compareRowIdentity(left, right);
	if (leftValue === null) return 1;
	if (rightValue === null) return -1;

	let comparison;
	if (typeof leftValue === "number" && typeof rightValue === "number") comparison = leftValue - rightValue;
	else
		comparison = String(leftValue).localeCompare(String(rightValue), undefined, { numeric: true, sensitivity: "base" });
	if (comparison === 0) return compareRowIdentity(left, right);
	return sorting.direction === "ascending" ? comparison : -comparison;
}

function getSortValue(row, key) {
	const values = {
		source: row.source,
		publisher: row.publisher,
		domain: row.domain,
		firstContentDate: row.processing.firstContentDate,
		lastContentDate: row.processing.lastContentDate,
		lastFetchAt: row.fetch.lastFetchAt,
		total: row.processing.total,
		processed: row.processing.processed,
		remaining: row.processing.remaining,
		progress: row.processing.total === 0 ? 0 : row.processing.processed / row.processing.total,
		fetchStatus: row.fetch.status,
		processingStatus: row.processing.status,
	};
	return values[key] ?? null;
}

function compareRowIdentity(left, right) {
	return (
		left.domain.localeCompare(right.domain) ||
		left.source.localeCompare(right.source) ||
		left.publisher.localeCompare(right.publisher)
	);
}

function createFetchingRow(row) {
	const tableRow = document.createElement("tr");
	tableRow.append(
		textCell(row.source, "source-badge"),
		textCell(formatPublisher(row.source, row.publisher), "publisher"),
		textCell(row.domain, "domain"),
		textCell(formatContentDate(row.processing.firstContentDate), "date-cell"),
		textCell(formatContentDate(row.processing.lastContentDate), "date-cell"),
		textCell(formatInstant(row.fetch.lastFetchAt), "date-cell"),
		textCell(String(row.processing.total), "numeric"),
		createFetchStatusCell(row.fetch),
	);
	return tableRow;
}

function createProcessingRow(row) {
	const tableRow = document.createElement("tr");
	tableRow.append(
		textCell(row.source, "source-badge"),
		textCell(formatPublisher(row.source, row.publisher), "publisher"),
		textCell(row.domain, "domain"),
		textCell(String(row.processing.total), "numeric"),
		textCell(String(row.processing.processed), "numeric"),
		textCell(String(row.processing.remaining), "numeric"),
		createProgressCell(row.processing),
		createProcessingStatusCell(row.processing),
	);
	return tableRow;
}

function createFetchStatusCell(fetchState) {
	const cell = element("td", "status-cell");
	const line = element("div", "status-line");
	const status = getFetchStatus(fetchState);
	const pill = element("span", `pill ${status.color}`);
	const text = element("span", "fetch-status-text");
	pill.textContent = status.label;
	text.textContent = status.text;
	text.dataset.status = fetchState.status;
	text.dataset.nextFetchAt = fetchState.nextFetchAt ?? "";
	line.append(pill, text);
	cell.append(line);
	return cell;
}

function createProcessingStatusCell(processing) {
	const cell = element("td", "status-cell");
	const line = element("div", "status-line");
	const status = getProcessingStatus(processing);
	const pill = element("span", `pill ${status.color}`);
	pill.textContent = status.label;
	line.append(pill, document.createTextNode(status.text));
	cell.append(line);
	return cell;
}

function createProgressCell(processing) {
	const cell = element("td", "progress-cell");
	const summary = element("div", "progress-summary");
	const track = element("div", "progress-track");
	const fill = element("div", "progress-fill");
	const percent = processing.total === 0 ? 0 : Math.round((processing.processed / processing.total) * 100);
	if (processing.remaining === 0 && processing.total > 0) fill.classList.add("complete");
	fill.style.width = `${Math.min(percent, 100)}%`;
	track.append(fill);

	const label = element("span", "progress-percent");
	label.textContent = `${percent}%`;
	summary.append(track, label);
	cell.append(summary);
	return cell;
}

function createErrorDrawer(config) {
	const isOpen = state.drawers[state.view];
	const matchingErrors = getErrors(config.errorCategory);
	const drawer = element("section", `error-drawer${isOpen ? " open" : ""}`);
	const button = element("button", "error-toggle");
	button.type = "button";
	button.setAttribute("aria-expanded", String(isOpen));
	button.addEventListener("click", () => {
		state.drawers[state.view] = !state.drawers[state.view];
		renderView();
	});

	const label = element("span", "error-toggle-label");
	const count = element("span", "error-count");
	count.textContent = String(matchingErrors.length);
	label.append(document.createTextNode(config.errorTitle), count);
	const chevron = element("span", "chevron");
	chevron.setAttribute("aria-hidden", "true");
	chevron.textContent = "▼";
	button.append(label, chevron);
	drawer.append(button);
	if (isOpen) drawer.append(createErrorList(matchingErrors));
	return drawer;
}

function createErrorList(errors) {
	const list = element("div", "error-list");
	if (errors.length === 0) {
		const empty = element("div", "error-empty");
		empty.textContent = "No errors in this session.";
		list.append(empty);
		return list;
	}

	for (const error of errors) {
		const entry = element("div", "error-entry");
		const time = element("time", "error-time");
		const attribution = element("div", "error-attribution");
		const message = element("pre", "error-message");
		time.textContent = formatTime(error.occurredAt);
		attribution.textContent = `${error.domain} / ${error.source} / ${error.publisher}`;
		message.textContent = error.message;
		entry.append(time, attribution, message);
		list.append(entry);
	}
	return list;
}

function createLoadingRow(columnCount) {
	const row = element("tr", "loading-row");
	for (let index = 0; index < columnCount; index++) {
		const cell = document.createElement("td");
		const skeleton = element("span", "skeleton");
		skeleton.style.animationDelay = `${index * 70}ms`;
		cell.append(skeleton);
		row.append(cell);
	}
	return row;
}

function createMessageRow(columnCount) {
	const row = element("tr", "connection-row");
	const cell = document.createElement("td");
	cell.colSpan = columnCount;
	cell.textContent = "Dashboard connection unavailable. Retrying…";
	row.append(cell);
	return row;
}

function createEmptyRow(columnCount) {
	const row = element("tr", "empty-row");
	const cell = document.createElement("td");
	cell.colSpan = columnCount;
	cell.textContent = "No enabled publishers are configured for this workspace.";
	row.append(cell);
	return row;
}

function getFetchStatus(fetchState) {
	if (fetchState.status === "fetching") return { label: "Fetching", color: "blue", text: "Fetching now" };
	if (fetchState.status === "waiting") {
		return { label: "Waiting", color: "green", text: `Next fetch in ${formatCountdown(fetchState.nextFetchAt)}` };
	}
	if (fetchState.status === "failed") {
		return {
			label: "Failed",
			color: "red",
			text: `Fetch failed · next fetch in ${formatCountdown(fetchState.nextFetchAt)}`,
		};
	}
	return { label: "Pending", color: "slate", text: "Not fetched yet" };
}

function getProcessingStatus(processing) {
	if (processing.status === "processing") {
		return { label: "Processing", color: "amber", text: `Processing · ${processing.active} active` };
	}
	if (processing.status === "pending") {
		return { label: "Queued", color: "slate", text: `Queued · ${processing.remaining} remaining` };
	}
	if (processing.status === "retrying") return { label: "Retrying", color: "amber", text: "Retrying" };
	if (processing.status === "failed") return { label: "Failed", color: "red", text: "Processing failed" };
	return { label: "Complete", color: "green", text: "Up to date" };
}

function refreshCountdowns() {
	if (state.view !== "fetching") return;
	for (const text of document.querySelectorAll(".fetch-status-text")) {
		if (text.dataset.status === "waiting")
			text.textContent = `Next fetch in ${formatCountdown(text.dataset.nextFetchAt)}`;
		if (text.dataset.status === "failed") {
			text.textContent = `Fetch failed · next fetch in ${formatCountdown(text.dataset.nextFetchAt)}`;
		}
	}
}

function updateConnection() {
	connectionLabel.classList.toggle("disconnected", !state.connected);
	connectionLabel.lastChild.textContent = state.connected ? "Live" : "Reconnecting";
	if (state.snapshot) updatedAt.textContent = `Updated ${formatTime(state.snapshot.generatedAt)}`;
	else updatedAt.textContent = "Waiting for dashboard";
}

function updateErrorCounts() {
	for (const count of document.querySelectorAll(".nav-count")) {
		const errorCount = getErrors(count.dataset.count).length;
		count.textContent = String(errorCount);
		count.hidden = errorCount === 0;
	}
}

function getErrors(category) {
	return state.snapshot?.errors.filter((error) => error.category === category) ?? [];
}

function formatPublisher(source, publisher) {
	if (source === "reddit") return `r/${publisher}`;
	if (["youtube", "telegram", "twitter"].includes(source)) return `@${publisher}`;
	return publisher;
}

function formatContentDate(value) {
	if (!value) return "—";
	return new Date(`${value}T00:00:00Z`).toLocaleDateString();
}

function formatInstant(value) {
	return value ? new Date(value).toLocaleString() : "—";
}

function formatTime(value) {
	return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function formatCountdown(value) {
	if (!value) return "—";
	const seconds = Math.max(Math.ceil((new Date(value).getTime() - Date.now()) / 1000), 0);
	if (seconds === 0) return "now";
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.ceil(seconds / 60);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	const remainingMinutes = minutes % 60;
	return remainingMinutes === 0 ? `${hours}h` : `${hours}h ${remainingMinutes}m`;
}

function textCell(value, className) {
	const cell = document.createElement("td");
	if (className === "source-badge") {
		const badge = element("span", className);
		badge.textContent = value;
		cell.append(badge);
		return cell;
	}
	cell.className = className;
	cell.textContent = value;
	return cell;
}

function element(tagName, className) {
	const node = document.createElement(tagName);
	node.className = className;
	return node;
}
