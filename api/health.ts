import type { IncomingMessage, ServerResponse } from "node:http";
import { config } from "../src/config.js";
export default function handler(_req: IncomingMessage,res: ServerResponse & { status(code:number): any; json(value:unknown): any }){res.status(200).json({ok:true,version:config.pluginVersion});}
