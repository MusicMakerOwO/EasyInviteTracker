import * as dotenv from "dotenv";
import {Log} from "./Utils/Log";

dotenv.config({ path: `${__dirname}/../.env`, quiet: true });

for (const key of ['TOKEN', 'APP_ID']) {
	if (!process.env[key]) {
		Log('ERROR', `[~] Missing ${key} in .env`);
		process.exit(1);
	}
}

export const config = {
	TOKEN: process.env.TOKEN!,
	APP_ID: process.env.APP_ID!,
	// env values are always strings, "false" would count as on without this
	DEV_MODE: !['', '0', 'false'].includes((process.env.DEV_MODE ?? '').toLowerCase()),
	API_KEY: process.env.API_KEY ?? '',
};