import { z } from "zod";
import { BaseSourceState } from "../base-state.js";

const skippedStateSchema = z.record(z.string(), z.record(z.string(), z.string()).default({})).default({});

type SkippedState = z.infer<typeof skippedStateSchema>;

export class YouTubeSkippedState extends BaseSourceState<SkippedState> {
	protected schema = skippedStateSchema;

	constructor(workspacePath: string) {
		super(workspacePath, "skipped-youtube.yaml");
	}

	isSkipped(channelId: string, videoId: string): boolean {
		return Boolean(this.state[channelId.toLowerCase()]?.[videoId]);
	}

	async markSkipped(channelId: string, videoId: string, reason: string): Promise<void> {
		const id = channelId.toLowerCase();
		if (!this.state[id]) {
			this.state[id] = {};
		}

		this.state[id][videoId] = reason;
		await this.save();
	}

	protected getDefaultState(): SkippedState {
		return {};
	}
}
