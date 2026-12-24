// Who did what on this server, a line each, so that it can be told later. People are named by their id only: once
// someone is deleted, nothing here leads to them.
import { appendFileSync, existsSync, renameSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { config } from "./config.ts";

const file = resolve(import.meta.dirname, `../../.local/${config.network}-activity.jsonl`);
const LARGEST = 1_000_000;

/** `about` must hold no password, code, token or signature. */
export function record(who: string, did: string, about: object = {}) {
  try {
    // Two files at most, so that nobody can fill the disk.
    if (existsSync(file) && statSync(file).size > LARGEST) renameSync(file, `${file}.old`);
    appendFileSync(file, `${JSON.stringify({ at: new Date(Date.now()).toISOString(), who, did, ...about })}\n`, { mode: 0o600 });
  } catch (error) {
    console.error("activity:", (error as Error).message); // what was done is done
  }
}
