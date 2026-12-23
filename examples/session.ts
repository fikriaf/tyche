// Opens a session on the server. Both return the headers to send with every request.
import { signIn, type Key } from "../backend/src/treasury.ts";

const post = async (url: string, path: string, body: unknown) => {
  const answer = await fetch(`${url}/api/account/${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  if (!answer.ok) throw new Error((await answer.json()).error);
  return { cookie: answer.headers.getSetCookie()[0].split(";")[0] };
};

/** For scripts that sign with the owner key anyway. The signature opens a session and can do nothing else. */
export async function withKey(url: string, key: Key) {
  const { challenge } = await (await fetch(`${url}/api/account/challenge`)).json();
  return post(url, "key", signIn(key, new URL(url).host, challenge));
}

/** For scripts that only read. They need the name and the password you sign in with, and no key. */
export function withPassword(url: string) {
  const { TYCHE_NAME: name, TYCHE_PASSWORD: password } = process.env;
  if (!name || !password) throw new Error("Set TYCHE_NAME and TYCHE_PASSWORD to what you sign in with.");
  return post(url, "sign-in", { name, password });
}
