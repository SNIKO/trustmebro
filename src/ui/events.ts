import type { SourceId } from "../config.js";

export type ProgressEvent =
	| { type: "publisher-register"; domain: string; sourceId: SourceId; publisher: string }
	| {
			type: "publisher-fetch-start";
			domain: string;
			sourceId: SourceId;
			publisher: string;
			startedAt: Date;
	  }
	| {
			type: "publisher-fetch-complete";
			domain: string;
			sourceId: SourceId;
			publisher: string;
			finishedAt: Date;
	  }
	| {
			type: "publisher-fetch-error";
			domain: string;
			sourceId: SourceId;
			publisher: string;
			finishedAt: Date;
			message: string;
	  }
	| {
			type: "publisher-wait";
			domain: string;
			sourceId: SourceId;
			publisher: string;
			nextFetchAt: Date;
	  }
	| { type: "content-raw-added"; domain: string; sourceId: SourceId; publisher: string; count: number }
	| { type: "content-processed-removed"; domain: string; sourceId: SourceId; publisher: string; count: number }
	| { type: "content-index-start"; domain: string; sourceId: SourceId; publisher: string }
	| { type: "content-index-complete"; domain: string; sourceId: SourceId; publisher: string }
	| { type: "content-index-error"; domain: string; sourceId: SourceId; publisher: string; message: string }
	| { type: "content-index-retry"; domain: string; sourceId: SourceId; publisher: string };

export interface ProgressReporter {
	emit(event: ProgressEvent): void;
}

export const noopProgressReporter: ProgressReporter = {
	emit(): void {},
};
