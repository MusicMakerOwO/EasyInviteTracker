import { client } from "../Client";
import config from "../config";
import { Database } from "../Database";
import { STATS_URL } from "./Constants";
import { Log } from "./Log";

/** Sends the numbers shown on the website to the API */
export async function PushStats(): Promise<void> {
	if (config.DEV_MODE) return Log('DEBUG', 'Posting stats is disabled in dev mode');
	if (!config.API_KEY) return Log('WARN', 'API_KEY is empty in config.json - Stats are not posted');

	try {
		const stats = {
			shardID: 0, // not sharded
			guilds: client.guilds.cache.size,
			users: client.users.cache.size,
			invites: Database.prepare("SELECT COUNT(*) FROM Invites").pluck().get() as number
		};

		const response = await fetch(STATS_URL, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'key': config.API_KEY
			},
			body: JSON.stringify(stats),
			signal: AbortSignal.timeout(10_000)
		});
		if (!response.ok) {
			return Log('ERROR', `[!] Could not post stats, the API answered ${response.status}: ${await response.text()}`);
		}

		Log('DEBUG', `Posted stats: ${stats.guilds} guilds, ${stats.users} users, ${stats.invites} invites`);
	} catch (error) {
		Log('ERROR', '[!] Could not post stats', error);
	}
}
