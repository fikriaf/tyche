// The people who share this server, when Supabase Auth keeps them. Only this server talks to it, with its service key.
// A browser gets a session of ours and never a token of Supabase's, so Supabase needs no address on the internet.
import { config } from "./config.ts";
import { BadRequest } from "./guard.ts";

const ROLES = ["admin", "viewer"] as const;
export type Role = (typeof ROLES)[number];
export interface Person {
  id: string;
  email: string;
  /** Nothing for someone in Supabase whom no admin let in here. */
  role?: Role;
  /** Has not opened the invitation yet. */
  isPending: boolean;
}

class Refusal extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
/** What a person can do something about. Everything else goes to the log. */
const WORDS: Record<string, [status: number, words: string]> = {
  email_exists: [409, "Someone with this email is in Supabase already."],
  otp_expired: [403, "This link was used already, or it is too old. Ask an admin for a new one."],
  user_not_found: [404, "This person is no longer in the team."],
  validation_failed: [400, "Enter a valid email address."],
  email_address_invalid: [400, "Enter a valid email address."],
  weak_password: [400, "Supabase finds this password too weak. Choose another."],
  over_request_rate_limit: [429, "Supabase takes no more requests at the moment. Try again in a few minutes."],
};

async function ask(method: string, path: string, body?: object): Promise<any> {
  const { url, key } = config.team!;
  let res: Response;
  try {
    res = await fetch(`${url}${path}`, {
      method,
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body && JSON.stringify(body),
      redirect: "error", // the key goes nowhere else
      signal: AbortSignal.timeout(10_000),
    });
  } catch (error) {
    console.error("Supabase Auth did not answer:", (error as any).cause?.code ?? (error as Error).message);
    throw new BadRequest("The sign-in service does not answer. Try again in a moment.", 503);
  }
  const reply: any = await res.json().catch(() => ({}));
  if (!res.ok) throw new Refusal(res.status, String(reply.error_code), String(reply.msg ?? reply.message));
  return reply;
}
/** For what only fails when something is wrong, which the person asking should hear in plain words. */
async function must(method: string, path: string, body?: object) {
  try {
    return await ask(method, path, body);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    const [status, words] = WORDS[error.code] ?? [];
    if (words) throw new BadRequest(words, status);
    console.error(`Supabase Auth refused ${method} ${path.split("?")[0]}: ${error.status} ${error.code} ${error.message}`);
    throw new BadRequest("The sign-in service refused this. The server's log says why.", 502);
  }
}

/** People can write to their own `user_metadata`. Only the service key can write to `app_metadata`. */
const toPerson = (user: any): Person => ({
  id: user.id,
  email: user.email ?? "",
  role: ROLES.find((role) => role === user.app_metadata?.tyche),
  isPending: !user.email_confirmed_at,
});
const isBanned = (user: any) => Date.parse(user.banned_until) > Date.now();

export const toId = (id: unknown): string => {
  if (typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return id;
  throw new BadRequest("Name a person by their id.");
};
export const toRole = (role: unknown): Role => {
  const known = ROLES.find((one) => one === role);
  if (!known) throw new BadRequest(`Choose a role: ${ROLES.join(" or ")}.`);
  return known;
};
const toEmail = (email: unknown) => {
  if (typeof email === "string" && email.length <= 255 && /^\S+@\S+$/.test(email.trim())) return email.trim().toLowerCase();
  throw new BadRequest("Enter a valid email address.");
};

export async function people(): Promise<Person[]> {
  const all: Person[] = [];
  for (let page = 1; ; page++) {
    const { users } = await must("GET", `/admin/users?page=${page}&per_page=1000`);
    all.push(...users.map(toPerson));
    if (users.length < 1_000) return all;
  }
}

/** Nothing when the person is gone or shut out. */
export async function find(id: string): Promise<Person | undefined> {
  try {
    const user = await ask("GET", `/admin/users/${toId(id)}`);
    return isBanned(user) ? undefined : toPerson(user);
  } catch (error) {
    if (error instanceof Refusal && error.code === "user_not_found") return;
    if (error instanceof Refusal) throw new BadRequest("The sign-in service refused this. The server's log says why.", 502);
    throw error;
  }
}

const NOT_IN = ["invalid_credentials", "email_not_confirmed", "user_banned", "validation_failed"];
/** Nothing when the email or the password is wrong. */
export async function knows(email: unknown, password: unknown): Promise<Person | undefined> {
  try {
    return toPerson((await ask("POST", "/token?grant_type=password", { email: String(email).trim(), password: String(password) })).user);
  } catch (error) {
    if (!(error instanceof Refusal)) throw error;
    if (NOT_IN.includes(error.code)) return;
    if (error.status === 429) throw new BadRequest("Too many tries. Wait a minute, then try again.", 429);
    console.error(`Supabase Auth refused a sign-in: ${error.status} ${error.code} ${error.message}`);
    throw new BadRequest("The sign-in service refused this. The server's log says why.", 502);
  }
}

export const add = async (email: unknown, password: string, role: Role): Promise<Person> =>
  toPerson(await must("POST", "/admin/users", { email: toEmail(email), password, email_confirm: true, app_metadata: { tyche: role } }));

const link = async (type: "invite" | "recovery", email: string) => {
  const user = await must("POST", "/admin/generate_link", { type, email });
  return { id: user.id as string, token: `${type}.${user.hashed_token}` };
};
/** A new person, who can't do anything until the role is written too. */
export async function invite(email: unknown, role: unknown): Promise<string> {
  const wanted = toRole(role), to = toEmail(email);
  // Else a stranger could sign up there with this email first, and would have the role.
  if (!(await must("GET", "/settings")).disable_signup)
    throw new BadRequest("Turn off sign-ups in Supabase first (DISABLE_SIGNUP). A stranger could take the invitation.", 409);
  const { id, token } = await link("invite", to);
  await setRole(id, wanted);
  return token;
}
/** For someone who lost the invitation or the password. The link before this one stops working. */
export async function newLink(id: unknown): Promise<string> {
  const { email, role, isPending } = toPerson(await must("GET", `/admin/users/${toId(id)}`));
  if (!role) throw new BadRequest("Choose a role for this person first.", 409);
  return (await link(isPending ? "invite" : "recovery", email)).token;
}
export const setRole = async (id: string, role: Role): Promise<Person> =>
  toPerson(await must("PUT", `/admin/users/${toId(id)}`, { app_metadata: { tyche: role } }));
export const setPassword = async (id: string, password: string): Promise<Person> =>
  toPerson(await must("PUT", `/admin/users/${toId(id)}`, { password }));
export const remove = async (id: string): Promise<void> => void (await must("DELETE", `/admin/users/${toId(id)}`));

/** Works once for each link. */
export async function redeem(token: unknown): Promise<Person> {
  const [, type, token_hash] = /^(invite|recovery)\.(\w{40,100})$/.exec(String(token)) ?? [];
  if (!type) throw new BadRequest("This link is not complete. Copy all of it.");
  return toPerson((await must("POST", "/verify", { type, token_hash })).user);
}
